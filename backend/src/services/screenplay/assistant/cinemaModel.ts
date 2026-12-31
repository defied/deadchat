// The assistant only uses models trained for cinema. It never falls back to
// the chat model or the screenplay model: with no cinema model set, it says so.

import { getShotCheckModel } from '../../media/settings';

/**
 * Model families made for film work. ShotVL (Vchitect, ShotVL-3B and 7B) is
 * trained on shots from films to read cinematography.
 */
const CINEMA_FAMILIES = [/shot[-_]?vl/i];

export const isCinemaModel = (model: string): boolean => CINEMA_FAMILIES.some((f) => f.test(model));

export function cinemaModel(): string {
  const model = getShotCheckModel();
  if (!model) throw new Error('The assistant needs a cinema model. An admin can set one (e.g. shotvl:7b) in Admin › Media, under Cinematography model.');
  if (!isCinemaModel(model)) throw new Error(`${model} isn’t a cinema model, so the assistant won’t use it. An admin can set ShotVL (e.g. shotvl:7b) in Admin › Media, under Cinematography model.`);
  return model;
}
