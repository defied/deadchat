#!/usr/bin/env python3
"""Build src/services/ufo/catalogData.json: what the government's own index says about each released file.

Usage: build-ufo-catalog.py OFFICIAL_CSV DVIDS_FILES_TXT [EXTRA_CSV]
  OFFICIAL_CSV     war.gov/UFO's uap-data.csv (US government work). It has the "Video Pairing" and
                   "PDF Pairing" columns that say which recording belongs to which report.
  DVIDS_FILES_TXT  any text with a DVIDS video id and its DOD_######### file name on the same line.
  EXTRA_CSV        optional index of newer releases without pairings (record titles only).
"""
import csv, json, os, re, sys
from urllib.parse import unquote

ID = re.compile(r'\b([A-Z]{3,4})[ -]?UAP-(D|PR|VM)?-?0*(\d{1,3})\b', re.I)

def norm(m):
    return f"{m[1].upper()}-UAP-{(m[2] or 'D').upper()}{int(m[3]):03d}"

def first_id(s):
    m = ID.search(s)
    return norm(m) if m else None

def stem(url):
    s = os.path.splitext(unquote(url.strip()).split('/')[-1])[0]
    return re.sub(r'[^a-z0-9]', '', s.lower())

def blurb(s):
    s = re.split(r'\n\s*Video Description:|This video description is provided|Readers should not interpret', s)[0]
    s = re.sub(r'\s+', ' ', s).strip()
    return s if len(s) <= 700 else s[:700].rsplit(' ', 1)[0] + '…'

official, files, extra = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else None)
rows = [r for r in csv.DictReader(open(official, encoding='utf-8-sig')) if (r.get('Title') or '').strip()]
dod = {}
for line in open(files, errors='replace'):
    d = re.search(r'DOD_(\d{9})', line)
    if d:
        for v in re.findall(r'(?<!\d)(\d{7})(?!\d)', line):
            dod[v] = 'DOD_' + d[1]

out, by_title = {}, {}
for r in rows:
    title = re.sub(r'\s+', ' ', r['Title']).strip()
    key = first_id(title.split(',')[0]) or title
    n, base = 2, key
    while key in out:            # the index reuses a few ids
        key = f'{base}#{n}'; n += 1
    v = (r['DVIDS Video ID'] or '').strip()
    out[key] = {k: x for k, x in dict(
        title=title, type=r['Type'].strip(), released=r['Release Date'].strip(), date=(r['Incident Date'] or '').strip(),
        location=(r['Incident Location'] or '').strip(), agency=(r['Agency'] or '').strip(), blurb=blurb(r['Description Blurb'] or ''),
        dvids=v, file=dod.get(v, ''), stem=stem(r['PDF | Image Link'] or '') if r['Type'].strip() != 'VID' else '').items() if x and x != 'N/A'}
    out[key]['_v'], out[key]['_p'] = r['Video Pairing'] or '', r['PDF Pairing'] or ''
    by_title[re.sub(r'\W+', '', title.lower())] = key

unresolved = []
for key, x in out.items():
    pairs, groups = [], []
    for col in ('_v', '_p'):
        for part in filter(None, (p.strip() for p in x.pop(col).split('|'))):
            if part.startswith('TAG:') or not re.search(r'\d', part) and re.sub(r'\W+', '', part.lower()) not in by_title:
                if 'Event' in part or part.startswith('TAG:'):
                    groups.append(part.replace('TAG:', '').strip()); continue
            m = re.match(r'PR-?0*(\d+)$', part)
            i = f'DOW-UAP-PR{int(m[1]):03d}' if m else first_id(part)
            if i and f'{i}#2' in out: continue   # reused id: the other side of the pairing says which one
            i = i if i in out else by_title.get(re.sub(r'\W+', '', part.lower()))
            if i and i != key: pairs.append(i)
            elif not i: unresolved.append((key, part))
    # Pairings stated in the description ("An accompanying mission report, DoW-UAP-D23, …")
    for m in ID.finditer(x.get('blurb', '')):
        i = norm(m)
        if i in out and f'{i}#2' not in out and i != key and re.search(r'accompanying|described in|related|see ', x['blurb'][max(0, m.start() - 90):m.start()], re.I): pairs.append(i)
    if pairs: x['pairs'] = sorted(set(pairs))
    if groups: x['groups'] = sorted(set(groups))
for key, x in list(out.items()):         # make pairings mutual
    for p in x.get('pairs', []):
        out[p]['pairs'] = sorted(set(out[p].get('pairs', [])) | {key})

if extra:
    seen = {x['title'].lower() for x in out.values()}
    for r in csv.DictReader(open(extra, encoding='utf-8-sig')):
        i = first_id(r['official_id'] or '')
        if not i or r['raw_title'].strip().lower() in seen or i in out: continue
        parts = [p.strip() for p in r['raw_title'].split(',')]
        year = parts[-1] if re.search(r'\d{4}$', parts[-1]) else ''
        out[i] = {k: v for k, v in dict(title=r['raw_title'].strip(), type=r['type'], released=r['release_date'], date=year,
            location=', '.join(parts[2:-1]) if year and 'Report' in r['raw_title'] else '', agency=r['agency'], dvids=r['dvids_video_id'], file=dod.get(r['dvids_video_id'], '')).items() if v}

here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'services', 'ufo', 'catalogData.json')
with open(here, 'w') as f:
    f.write('{\n' + ',\n'.join(f'{json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}' for k, v in out.items()) + '\n}\n')
vids = [x for x in out.values() if x['type'] == 'VID']
print(len(out), 'records;', len(vids), 'videos,', sum('file' in x for x in vids), 'with file names,', sum(any(out[p]['type'] == 'PDF' for p in x.get('pairs', [])) for x in vids), 'paired with a report')
print('unresolved pairings:', unresolved[:12], len(unresolved))
