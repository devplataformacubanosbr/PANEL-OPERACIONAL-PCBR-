import React from 'react';
import { flattenChatMarkdown } from './chatMarkdownFormat';

export { flattenChatMarkdown };

/** Renderiza **negrita** sin interpretar HTML. */
export function renderChatMarkdown(text) {
  const source = flattenChatMarkdown(text);
  const parts = source.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    const bold = part.match(/^\*\*([^*]+)\*\*$/);
    if (bold) return <strong key={index}>{bold[1]}</strong>;
    return <span key={index}>{part}</span>;
  });
}
