async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function sendToActiveTab(message) {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error('No hay una pestaña activa.');
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (err) {
    throw new Error('No pude hablar con esta página. Recargá la pestaña e intentá de nuevo.');
  }
}

export async function getPageContext() {
  const tab = await getActiveTab();
  if (!tab) return { ok: false, error: 'No hay una pestaña activa.' };

  const base = {
    url: tab.url || '',
    title: tab.title || '',
  };

  try {
    const page = await chrome.tabs.sendMessage(tab.id, { action: 'getPageContext' });
    return { ok: true, ...base, ...(page || {}) };
  } catch {
    return {
      ok: true,
      ...base,
      fields: [],
      note: 'Esta página no expone el formulario a la extensión, o hay que recargarla.',
    };
  }
}

export async function fillActiveClientForm() {
  const { activeClient } = await chrome.storage.local.get(['activeClient']);
  if (!activeClient?.nombre) {
    throw new Error('No hay un cliente activo. Buscalo y activalo primero.');
  }
  const response = await sendToActiveTab({ action: 'fillForm', data: activeClient });
  return {
    ok: true,
    cliente: activeClient.nombre,
    campos_rellenados: response?.count ?? 0,
  };
}

export async function fillPageField({ index, label, name, value }) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error('Falta el valor a insertar.');
  }
  const response = await sendToActiveTab({
    action: 'fillField',
    index,
    label,
    name,
    value: String(value),
  });
  if (!response?.ok) {
    throw new Error(response?.error || 'No encontré ese campo en la página.');
  }
  return response;
}
