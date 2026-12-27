// Printable breakdown sheets, shooting schedule and cast work days: standalone
// pages opened in their own window, to print or save as PDF.

import { CATEGORIES, CATEGORY_LABEL, dateText, hoursText, pagesText, workDays, type DayRow, type SceneRow, type Schedule } from './production.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function page(title: string, sub: string, body: string, landscape = false): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - ${esc(sub)}</title><style>
@page { size: letter${landscape ? ' landscape' : ''}; margin: 0.5in; }
* { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
body { font: 10pt/1.35 Arial, Helvetica, sans-serif; color: #000; margin: 0; }
h1 { font-size: 15pt; margin: 0; } h1 small { display: block; font-size: 10pt; font-weight: 400; margin: 2pt 0 12pt; }
table { width: 100%; border-collapse: collapse; } td, th { border: 1px solid #777; padding: 3pt 5pt; text-align: left; vertical-align: top; }
thead { display: table-header-group; } tr { break-inside: avoid; }
.day td { background: #222; color: #fff; font-weight: 700; } .end td { background: #ddd; font-weight: 700; }
.ext-day { background: #fff6b8; } .int-night { background: #cfe2ff; } .ext-night { background: #cdeccf; } .twilight { background: #ffd9e4; }
.sheet { break-after: page; } .sheet:last-child { break-after: auto; } .sheet h2 { font-size: 12pt; margin: 0 0 6pt; }
.grid { columns: 2; } .grid section { break-inside: avoid; margin-bottom: 8pt; } .grid h3 { font-size: 9pt; margin: 0; border-bottom: 1px solid #777; } .grid p { margin: 2pt 0; }
.dood td, .dood th { text-align: center; padding: 2pt; font-size: 8pt; } .dood th:first-child { text-align: left; } .hold { color: #777; }
</style></head><body><h1>${esc(title)}<small>${esc(sub)}</small></h1>${body}<script>window.onload = () => setTimeout(() => window.print(), 100);</script></body></html>`;
}

const tone = (r: SceneRow) => (r.part === 'twilight' ? 'twilight' : `${r.place === 'INT' ? 'int' : 'ext'}-${r.part}`);
const dayName = (d: DayRow) => `Day ${d.n}${d.date ? ` · ${dateText(d.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}` : ''}`;

export function breakdownHtml(title: string, rows: SceneRow[]): string {
  return page(
    title,
    'Breakdown sheets',
    rows
      .map(
        (r) => `<div class="sheet"><h2>${esc(r.no)}. ${esc(r.heading)}</h2><p>${pagesText(r.eighths)} pages${r.synopsis ? `<br>${esc(r.synopsis)}` : ''}</p><div class="grid">${CATEGORIES.map((c) => {
          const items = r.items.filter((i) => i.cat === c);
          return items.length ? `<section><h3>${CATEGORY_LABEL[c]}</h3>${items.map((i) => `<p>${esc(i.name)}</p>`).join('')}</section>` : '';
        }).join('')}</div></div>`,
      )
      .join(''),
  );
}

export function scheduleHtml(title: string, plan: Schedule): string {
  const row = (r: SceneRow) =>
    `<tr class="${tone(r)}"><td>${esc(r.no)}</td><td><b>${esc(r.heading)}</b>${r.synopsis ? `<br>${esc(r.synopsis)}` : ''}</td><td>${esc(r.cast.join(', '))}</td><td>${pagesText(r.eighths)}</td><td>${r.minutes == null ? '' : hoursText(r.minutes)}</td></tr>`;
  const days = plan.days.map(
    (d) =>
      `<tr class="day"><td colspan="5">${esc(dayName(d))}${d.note ? ` · ${esc(d.note)}` : ''}</td></tr>${d.scenes.map(row).join('')}<tr class="end"><td colspan="3">End of day ${d.n}</td><td>${pagesText(d.eighths)}</td><td>${d.minutes ? hoursText(d.minutes) : ''}</td></tr>`,
  );
  const left = plan.unscheduled.length ? `<tr class="day"><td colspan="5">Not placed</td></tr>${plan.unscheduled.map(row).join('')}` : '';
  return page(title, 'Shooting schedule', `<table><thead><tr><th>Scene</th><th>Set</th><th>Cast</th><th>Pages</th><th>Time</th></tr></thead><tbody>${days.join('')}${left}</tbody></table>`);
}

export function workDaysHtml(title: string, days: DayRow[]): string {
  const head = days.map((d) => `<th>${d.n}${d.date ? `<br>${esc(dateText(d.date, { day: 'numeric', month: 'short' }))}` : ''}</th>`).join('');
  const body = workDays(days)
    .map((w) => `<tr><th>${esc(w.name)}</th>${w.codes.map((c) => `<td class="${c === 'H' ? 'hold' : ''}">${c}</td>`).join('')}<td>${w.work}</td><td>${w.hold}</td></tr>`)
    .join('');
  return page(title, 'Cast work days (Day Out of Days)', `<table class="dood"><thead><tr><th>Cast</th>${head}<th>Work</th><th>Hold</th></tr></thead><tbody>${body}</tbody></table>`, true);
}

/** Open a page to print; false when the browser blocked the window. */
export function openPrint(html: string): boolean {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write(html);
  w.document.close();
  return true;
}
