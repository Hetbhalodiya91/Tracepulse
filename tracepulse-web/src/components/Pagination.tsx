import { useState } from 'react';

const size = 20;

export function usePagination(key: string) {
  const [cursor, setCursor] = useState({ key, page: 0 });
  if (cursor.key !== key) setCursor({ key, page: 0 });
  return function paginate<T>(items: T[], label: string) {
    const pages = Math.ceil(items.length / size);
    const page = Math.max(0, Math.min(cursor.key === key ? cursor.page : 0, pages - 1));
    const start = page * size;
    return {
      rows: items.slice(start, start + size),
      controls: pages > 1 && (
        <nav aria-label={label} className="flex flex-wrap items-center justify-end gap-2 py-2 text-sm">
          <span role="status">{start + 1}–{Math.min(start + size, items.length)} of {items.length}</span>
          <button type="button" className="tp-button" disabled={!page} onClick={() => setCursor({ key, page: page - 1 })}>Previous</button>
          <button type="button" className="tp-button" disabled={page + 1 >= pages} onClick={() => setCursor({ key, page: page + 1 })}>Next</button>
        </nav>
      ),
    };
  };
}
