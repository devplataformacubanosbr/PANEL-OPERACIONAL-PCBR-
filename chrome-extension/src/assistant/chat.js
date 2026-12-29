import { invokeAiProxy } from './session.js';
import { ASSISTANT_TOOLS, executeAssistantTool, getAssistantRuntimeContext } from './tools.js';

const MODEL_TEXT = 'openai/gpt-oss-120b';
const HISTORY_KEY = 'extensionAiChatMessages';
const DEFAULT_GREETING = {
  role: 'assistant',
  content: 'Hola. Soy el asistente de la extensión. Puedo consultar clientes, revisar el formulario de esta página y autocompletar con el cliente activo.',
};

function extractMessageContent(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content.trim();
  if (Array.isArray(message.content)) {
    return message.content.map((part) => part?.text || '').join('').trim();
  }
  return '';
}

export async function loadChatHistory() {
  const stored = await chrome.storage.local.get([HISTORY_KEY]);
  const messages = stored[HISTORY_KEY];
  if (Array.isArray(messages) && messages.length > 0) return messages;
  return [DEFAULT_GREETING];
}

export async function saveChatHistory(messages) {
  await chrome.storage.local.set({ [HISTORY_KEY]: messages });
}

export async function clearChatHistory() {
  const greeting = [DEFAULT_GREETING];
  await saveChatHistory(greeting);
  return greeting;
}

function buildSystemPrompt(runtime) {
  const clientLine = runtime.cliente_activo
    ? `Cliente activo ahora: ${runtime.cliente_activo.nombre}${runtime.cliente_activo.id ? ` (ID ${runtime.cliente_activo.id})` : ''}${runtime.cliente_activo.cpf ? `, CPF ${runtime.cliente_activo.cpf}` : ''}.`
    : 'Ahora no hay un cliente activo en la extensión.';
  const pageLine = runtime.pagina
    ? `Página abierta: ${runtime.pagina.title || 'sin título'} — ${runtime.pagina.url || 'sin URL'}. Campos detectados: ${runtime.pagina.campos}.`
    : 'No pude leer la página abierta.';

  return `Eres el asistente de IA de la extensión CBR Auto-Fill, usada por operarios de una agencia migratoria en Brasil.
Tu trabajo es ayudar a consultar el panel y a completar formularios en la página abierta (SERPRO, Policía Federal, Migración, Tally y sitios parecidos).
${clientLine}
${pageLine}

REGLAS:
- Respondé siempre en español, claro y breve.
- Solo hablá de clientes, trámites, documentos, policía/postos y el formulario de esta página. Si preguntan otra cosa, redirigí al trabajo operativo.
- Nunca inventes IDs, CPF, documentos ni datos de ficha. Si no lo consultaste con una herramienta, no lo afirmes.
- Nunca pidas ni reveles claves del portal, contraseñas ni tokens.
- No podés borrar clientes, documentos ni trámites.
- Antes de autocompletar, confirmá que hay un cliente activo. Si el usuario nombra a otra persona, buscala, activala y después rellená.
- Si preguntan qué hay en esta página o qué falta completar, usá getPageContext.
- Si piden rellenar el formulario, usá fillActiveClientForm. Si piden un campo puntual, usá fillPageField.
- Si preguntan por un cliente, usá searchClientsByName y después getClienteDetails.
- Si piden mandar un formulario, pedí el ID de lead y usá createClientFormLink. El cliente puede no existir todavía en el panel.
- Lista documentos y datos en líneas separadas. No uses tablas markdown.
- Un comprobante de pago no sirve para completar el CPF.
- Cuando menciones un cliente concreto, cerrá con [VIEW_CLIENT:ID:NOMBRE].`;
}

export async function chatWithAssistant(history, depth = 0) {
  if (depth > 6) {
    return 'Llegué al límite de pasos de esta consulta. Pedime de nuevo el cliente o el campo concreto.';
  }

  const runtime = await getAssistantRuntimeContext();
  const messages = [...history];
  if (!messages.some((m) => m.role === 'system')) {
    messages.unshift({ role: 'system', content: buildSystemPrompt(runtime) });
  }

  const data = await invokeAiProxy({
    model: MODEL_TEXT,
    messages,
    temperature: 0.1,
    max_tokens: 2048,
    tools: ASSISTANT_TOOLS,
    tool_choice: 'auto',
    reasoning_effort: 'low',
    reasoning_format: 'hidden',
  });

  const message = data.choices?.[0]?.message;
  if (!message) throw new Error('La IA no devolvió respuesta.');

  if (message.tool_calls && message.tool_calls.length > 0) {
    messages.push(message);
    for (const toolCall of message.tool_calls) {
      const functionName = toolCall.function?.name;
      let args = {};
      try {
        args = JSON.parse(toolCall.function?.arguments || '{}');
      } catch {
        args = {};
      }
      let result;
      try {
        result = await executeAssistantTool(functionName, args);
      } catch (err) {
        result = { ok: false, error: err.message || String(err) };
      }
      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        name: functionName,
        content: JSON.stringify(result),
      });
    }
    return chatWithAssistant(messages, depth + 1);
  }

  return extractMessageContent(message) || 'No pude armar una respuesta. Probá de nuevo con el cliente o el campo concreto.';
}

export function stripClientTags(text) {
  return String(text || '').replace(/\[VIEW_CLIENT:\d+:[^\]]+\]/g, '').trim();
}
