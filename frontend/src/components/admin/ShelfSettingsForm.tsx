// The affiliate ids behind the "Go deeper" sidebar in the screenplay assistant.

import { useEffect, useState } from 'react';
import * as api from '../../api/screenplays';
import type { ShelfSettings } from '../../api/screenplays';
import { Alert, Field, Section, errorMessage } from '../ui';

const FIELDS: Array<{ key: keyof ShelfSettings; label: string; placeholder: string; hint: string; join: string }> = [
  { key: 'bookshopId', label: 'Bookshop.org affiliate id (books)', placeholder: '12345', hint: 'The number under Update My Profile in your Bookshop.org affiliate account.', join: 'https://bookshop.org/affiliates' },
  { key: 'awinId', label: 'Awin publisher id (Libro.fm audiobooks)', placeholder: '123456', hint: 'Libro.fm must also accept you as a publisher inside Awin.', join: 'https://ui.awin.com/merchant-profile/25361' },
  { key: 'masterclassLink', label: 'MasterClass tracking link', placeholder: 'https://…{url}', hint: 'From FlexOffers. Put {url} where the course address goes.', join: 'https://www.flexoffers.com/affiliate-programs/masterclass-affiliate-program/' },
  { key: 'udemyLink', label: 'Udemy tracking link', placeholder: 'https://…{url}', hint: 'From Udemy’s affiliate network. Put {url} where the course address goes.', join: 'https://udemy.com/affiliate' },
];

export function ShelfSettingsForm() {
  const [saved, setSaved] = useState<ShelfSettings | null>(null);
  const [form, setForm] = useState<ShelfSettings | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = (s: ShelfSettings) => {
    setSaved(s);
    setForm(s);
  };
  useEffect(() => {
    api.getShelfSettings().then(load, (e) => setError(errorMessage(e)));
  }, []);
  const changed = !!form && !!saved && FIELDS.some((f) => form[f.key].trim() !== saved[f.key]);
  return (
    <Section title="Commission on books and courses" hint="The assistant’s sidebar links to things to buy. Fill in an id and that shop’s links earn you a commission, and say so. Leave it empty for plain links. Some shops don’t allow buying through your own links.">
      {error && <Alert onClose={() => setError('')}>{error}</Alert>}
      {form && (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              load(await api.updateShelfSettings(form));
            } catch (err) {
              setError(errorMessage(err, 'Couldn’t save'));
            } finally {
              setBusy(false);
            }
          }}
        >
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={<>{f.hint} <a href={f.join} target="_blank" rel="noreferrer">Join</a></>}>
              <input value={form[f.key]} placeholder={f.placeholder} aria-label={f.label} autoComplete="off" onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
            </Field>
          ))}
          <button className="btn btn-primary" disabled={busy || !changed}>{saved && !changed ? 'Saved' : 'Save'}</button>
        </form>
      )}
    </Section>
  );
}
