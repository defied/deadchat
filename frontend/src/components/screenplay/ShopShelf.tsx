// Beside the assistant chat: books, audiobooks and courses to buy that fit the
// latest question. Links that pay DeadChat a commission say so, right by the link.

import { ExternalLink, ShoppingBag, Star, X } from 'lucide-react';
import type { Shelf, ShelfItem } from '../../api/screenplays';

const KINDS: Array<[ShelfItem['kind'], string]> = [['book', 'Books'], ['audiobook', 'Audiobooks'], ['course', 'Video courses']];
const STORE: Record<ShelfItem['store'], string> = { bookshop: 'Bookshop.org', librofm: 'Libro.fm', masterclass: 'MasterClass (membership)', udemy: 'Udemy' };

const HIDDEN = 'sp-shop-hidden';
export const shelfHidden = () => localStorage.getItem(HIDDEN) === '1';
export const setShelfHidden = (hidden: boolean) => (hidden ? localStorage.setItem(HIDDEN, '1') : localStorage.removeItem(HIDDEN));

export function ShopShelf({ shelf, onClose }: { shelf: Shelf; onClose: () => void }) {
  return (
    <aside className="sp-comments sp-shop" aria-label="Books and courses to buy">
      <div className="sp-comments-head">
        <ShoppingBag size={15} /> <strong>Go deeper</strong>
        <span className="sp-grow" />
        <button className="icon-btn" onClick={onClose} aria-label="Hide books and courses">
          <X size={16} />
        </button>
      </div>
      <div className="sp-comments-list">
        <p className="sp-shop-note">{shelf.matched ? 'To buy, on what you asked about.' : 'Nothing here fits that question closely. General picks to buy:'}</p>
        {shelf.items.some((i) => i.paid) && <p className="sp-shop-note">DeadChat earns a commission if you buy through a link marked “Paid link”.</p>}
        {KINDS.map(([kind, label]) => {
          const items = shelf.items.filter((i) => i.kind === kind);
          return items.length > 0 && [<h4 key={kind} className="sp-shop-kind">{label}</h4>, ...items.map((i) => <Item key={i.id} i={i} />)];
        })}
      </div>
    </aside>
  );
}

function Item({ i }: { i: ShelfItem }) {
  return (
    <div className="sp-shop-item">
      <span>
        {/* The shop needs to see which site sent them, or the sale may not count. */}
        <a href={i.url} target="_blank" rel={i.paid ? 'sponsored noopener' : 'noopener noreferrer'} referrerPolicy={i.paid ? 'strict-origin-when-cross-origin' : undefined}>
          {i.title} <ExternalLink size={11} />
        </a>
        {i.paid && <span className="sp-shop-paid">Paid link</span>}
      </span>
      <small>{i.by} · {STORE[i.store]}</small>
      <span>{i.about}</span>
      {i.rating && (
        <small title={`Checked ${i.rating.asOf}`}>
          <Star size={11} /> {i.rating.value} out of 5 · {i.rating.count.toLocaleString()} ratings on {i.rating.from}
        </small>
      )}
    </div>
  );
}
