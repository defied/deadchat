// Where things open in the UFO files tab. Everything is in the URL, so the back button works and
// the chat beside it keeps its place.

import { createContext, useContext } from 'react';
import type { EdgeKind } from '../../api/ufo';

export interface GraphView {
  focus: string[];
  depth?: number;
  kinds?: EdgeKind[];
}
export interface UfoNav {
  openCase: (id: number) => void;
  /** A document opens at the page; a video or photo opens under Videos & photos. */
  openFile: (id: number, page?: number) => void;
  showGraph: (v: GraphView) => void;
  /** Open whatever a graph node stands for. */
  openNode: (id: string) => void;
}

export const UfoNavContext = createContext<UfoNav | null>(null);
export function useUfoNav(): UfoNav {
  const n = useContext(UfoNavContext);
  if (!n) throw new Error('UfoNavContext missing');
  return n;
}

export const KIND: Record<EdgeKind, { label: string; hint: string; group: Group }> = {
  official: { label: 'Official pairing', hint: 'The government’s index pairs these files', group: 'stated' },
  related: { label: 'Linked here', hint: 'Linked by a person or an agent, with a reason', group: 'stated' },
  reported_in: { label: 'Reported in', hint: 'The case was read from this file', group: 'stated' },
  same_incident: { label: 'Same incident', hint: 'Close in time and place, in different documents', group: 'incident' },
  similar_case: { label: 'Similar case', hint: 'The descriptions read alike', group: 'similar' },
  similar_file: { label: 'Similar file', hint: 'The documents’ text reads alike', group: 'similar' },
  similar_motion: { label: 'Similar motion', hint: 'Tracked objects move alike', group: 'similar' },
  similar_video: { label: 'Similar footage', hint: 'AI descriptions of the footage are alike', group: 'similar' },
  possible_report: { label: 'Possible report', hint: 'Same year and place as a video the index pairs with no report. A lead only', group: 'lead' },
  place: { label: 'Place', hint: 'Within about 25 km; coordinates are estimated from place names', group: 'shared' },
  object: { label: 'Object type', hint: 'The same kind of reported shape', group: 'shared' },
};
export type Group = 'stated' | 'incident' | 'similar' | 'lead' | 'shared';
export const GROUP: Record<Group, { label: string; dash: number[]; width: number; color: string }> = {
  stated: { label: 'Stated in the records or linked by someone', dash: [], width: 1.6, color: '#a1a1aa' },
  incident: { label: 'Probably the same incident', dash: [], width: 3.2, color: '#e4e4e7' },
  similar: { label: 'Similar, by AI comparison', dash: [7, 4], width: 1.2, color: '#8b8b95' },
  lead: { label: 'Possible, unconfirmed', dash: [1.5, 4], width: 2, color: '#d4d4d8' },
  shared: { label: 'Shared place or object type', dash: [], width: 0.8, color: '#5f5f69' },
};
export const KINDS = Object.keys(KIND) as EdgeKind[];
