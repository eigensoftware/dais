/** How a company looks on the floor. Pure functions, no scene. */

export const EMBLEMS = ['golf', 'scales', 'orrery', 'film', 'music', 'chart', 'voice', 'arena', 'beacon'] as const;
/** The monument in the middle of a company deck. */
export type EmblemKind = (typeof EMBLEMS)[number];

export const ATRIUMS = ['golf', 'scales', 'orrery', 'music', 'chart', 'voice', 'arena', 'beacon'] as const;
/** The courtyard around the monument. `beacon` is also the look for each emblem without a courtyard of its own. */
export type AtriumTheme = (typeof ATRIUMS)[number];

const pick = <T extends string>(list: readonly T[], raw: string | null | undefined): T | undefined => {
  const v = (raw ?? '').trim().toLowerCase();
  return list.find((x) => x === v);
};

/** Pick a product-evoking centerpiece from an explicit emblem or generic company keywords. */
export function emblemOf(companyName: string, explicit?: string | null): EmblemKind {
  const chosen = pick(EMBLEMS, explicit);
  if (chosen) return chosen;
  const s = companyName.toLowerCase();
  if (/putt|golf|green|fairway|tee/.test(s)) return 'golf';
  if (/legal|counsel|law|lex|court|jur/.test(s)) return 'scales';
  if (/dais|orchestr|agent|swarm|nexus|studio|\bhq\b|\bos\b/.test(s)) return 'orrery';
  if (/film|video|cinema|cut|edit|reel|show/.test(s)) return 'film';
  if (/music|guitar|fret|chord|synth|melody|rhythm|tempo|vinyl|strum|tuner|harmony|sonata|groove|ballad|riff|treble|octave|metronome/.test(s)) return 'music';
  if (/voice|speech|audio|language|lingua|acoustic|sound|translate|podcast|fluency/.test(s)) return 'voice';
  if (/stock|stonk|trade|quant|finan|market|fund|capital|equity|invest|portfolio|ticker|treasury|broker/.test(s)) return 'chart';
  if (/arena|stadium|sport|league|match|score|tourney|tournament|esport|champ|athlete|varsity|playoff|coliseum|halftime/.test(s)) return 'arena';
  return 'beacon';
}

/** The courtyard follows the emblem, unless the company names another one. */
export function atriumOf(emblem: EmblemKind, explicit?: string | null): AtriumTheme {
  return pick(ATRIUMS, explicit) ?? pick(ATRIUMS, emblem) ?? 'beacon';
}
