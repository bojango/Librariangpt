import { esc } from '../ui/format.js';
import { upNextSource } from './up-next-metadata.js';

function managerRow(item, index, length) {
  return `<div class="queue-manager-row" data-queue-id="${esc(item.queue_id)}"><div class="queue-manager-order">${item.position ?? index + 1}</div><div class="queue-manager-copy"><strong>${esc(item.title)}</strong><span>${esc(item.authors || '')}</span><small>${upNextSource(item)}</small></div><div class="queue-manager-actions"><button type="button" data-queue-move="up" aria-label="Move up" ${index === 0 ? 'disabled' : ''}>↑</button><button type="button" data-queue-move="down" aria-label="Move down" ${index === length - 1 ? 'disabled' : ''}>↓</button><button type="button" data-queue-lock="${item.locked ? '0' : '1'}">${item.locked ? 'Unlock' : 'Lock'}</button><button type="button" data-queue-remove>Remove</button></div></div>`;
}

export function upNextManagerRows(queue) {
  return queue.map((item, index) => managerRow(item, index, queue.length)).join('');
}
