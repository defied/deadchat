// Where the screenplay assistant's advice comes from: pages by, or interviews
// with, people who work in film, each opened and checked by hand before it was
// listed. The assistant reads the page itself and quotes it, so nothing here
// is a quote. To add one: check who is speaking and what they've done, and
// that the page is readable HTML (PDFs aren't read).

export const TOPICS = [
  'screenwriting', 'dialogue', 'structure', 'directing', 'actors', 'casting', 'cinematography', 'camera placement', 'camera movement', 'lenses',
  'lighting', 'color', 'editing', 'sound', 'music', 'production design', 'costume', 'visual effects', 'scheduling', 'budget', 'safety', 'intimacy',
  'pitching', 'documentary',
] as const;
export type Topic = (typeof TOPICS)[number];

export interface LibrarySource {
  url: string;
  title: string;
  /** Who is speaking and why they're worth listening to. */
  who: string;
  publisher: string;
  topics: Topic[];
  /** More words a question might use for what it covers. */
  about: string;
}

const ASC = 'American Cinematographer (ASC)';
const FM = 'Filmmaker Magazine';
const DGA = 'DGA Quarterly (Directors Guild of America)';
const HOLBEN = 'Jay Holben, technical editor of American Cinematographer and ASC associate member';
const SCRIPTNOTES = 'John August (Big Fish, Go) and Craig Mazin (Chernobyl), screenwriters';

export const LIBRARY: LibrarySource[] = [
  {
    url: 'https://theasc.com/article/lighting-a-set/', title: 'Lighting a Set with Stephen H. Burum, ASC', publisher: ASC,
    who: 'Stephen H. Burum, ASC, cinematographer (The Untouchables, Mission: Impossible; ASC Award for Hoffa)',
    topics: ['lighting', 'cinematography'], about: 'key light fill light separation shadows exposure meter day night interior set contrast coverage consistency',
  },
  {
    url: 'https://theasc.com/article/flashback-gordon-willis-asc-interview-at-afi-part-i/', title: 'Gordon Willis, ASC Interview at AFI: Part I', publisher: ASC,
    who: 'Gordon Willis, ASC, cinematographer (The Godfather, All the President’s Men, Annie Hall)',
    topics: ['lighting', 'cinematography', 'color'], about: 'low-key darkness underexposure period look faces shadow director look overhead light practical lamps continuity diffusion',
  },
  {
    url: 'https://theasc.com/article/shot-craft-fresh-perspectives/', title: 'Shot Craft: Fresh Perspectives', publisher: ASC,
    who: 'Michael Goi, ASC (American Horror Story) and Alan Caso, ASC (Six Feet Under), cinematographers',
    topics: ['cinematography', 'lighting', 'lenses', 'camera placement'], about: 'recurring set same location different look emotional state power high low angle wide long lens time of day practicals television',
  },
  {
    url: 'https://theasc.com/post/shot-craft/where-do-you-put-the-camera/', title: 'Where Do You Put the Camera?', publisher: ASC, who: HOLBEN,
    topics: ['camera placement', 'directing', 'cinematography'], about: 'point of view POV subjective objective eyeline blocking height angle coverage wide over-the-shoulder reaction shot close-up framing composition geography intimidating weak',
  },
  {
    url: 'https://theasc.com/article/shot-craft-camera-movement/', title: 'Shot Craft: Tools for Camera Movement', publisher: ASC, who: HOLBEN,
    topics: ['camera movement', 'cinematography'], about: 'handheld dolly zoom slider gimbal steadicam stabilizer crane jib drone tracking push in walk and talk long take oner tension',
  },
  {
    url: 'https://theasc.com/post/shot-craft/shot-craft-large-format-cinematography/', title: 'Large-Format Cinematography: A Close-Up', publisher: ASC, who: HOLBEN,
    topics: ['lenses', 'cinematography'], about: 'focal length depth of field field of view sensor full frame 65mm IMAX compression distortion crop factor aperture format',
  },
  {
    url: 'https://theasc.com/article/shot-craft-the-talking-head-shooting-interviews/', title: 'Shot Craft: The Talking Head, Shooting Interviews', publisher: ASC, who: HOLBEN,
    topics: ['documentary', 'lighting', 'camera placement', 'lenses'], about: 'interview three-point rembrandt key background eyeline 180-degree line two cameras window location',
  },
  {
    url: 'https://www.rogerdeakins.com/forums/topic/cinematography-advice/', title: 'Cinematography advice', publisher: 'rogerdeakins.com',
    who: 'Roger Deakins, CBE, ASC, BSC, cinematographer (Blade Runner 2049, 1917), answering a film student on his own forum',
    topics: ['cinematography', 'lenses'], about: 'inspiration process lens choice script imagination collaboration beginner student',
  },
  {
    url: 'https://www.bfi.org.uk/sight-and-sound/features/10-screenwriting-tips-from-maren-ade', title: '10 screenwriting tips from Maren Ade', publisher: 'Sight and Sound (BFI)',
    who: 'Maren Ade, writer-director (Toni Erdmann), from her BAFTA Screenwriters’ Lecture',
    topics: ['screenwriting', 'casting'], about: 'idea theme brainstorm draft rewrite revise character minor characters backstory personal story writers block',
  },
  {
    url: 'https://www.bfi.org.uk/features/writing-tips-from-top', title: 'Writing tips from the top', publisher: 'BFI', who: 'Jessica Jones, script editor',
    topics: ['screenwriting', 'structure'], about: 'short film redraft script development feedback funding protagonist arc overwritten too much dialogue common problems',
  },
  {
    url: 'https://johnaugust.com/2023/scriptnotes-episode-609-dialogue-and-character-voice-transcript', title: 'Scriptnotes 609: Dialogue and Character Voice', publisher: 'Scriptnotes / johnaugust.com', who: SCRIPTNOTES,
    topics: ['dialogue', 'screenwriting'], about: 'character voice exposition speech lines sound the same conflict listening dual dialogue conversation subtext on the nose',
  },
  {
    url: 'https://johnaugust.com/2022/scriptnotes-episode-532-scene-to-scene-transcript', title: 'Scriptnotes 531: Scene to Scene', publisher: 'Scriptnotes / johnaugust.com', who: SCRIPTNOTES,
    topics: ['structure', 'screenwriting', 'editing'], about: 'transition scene start end match cut pre-lap opening scene first scene ending cut to pacing',
  },
  {
    url: 'https://johnaugust.com/2012/scriptnotes-ep-28-how-to-cut-pages-transcript', title: 'Scriptnotes 28: How to cut pages', publisher: 'Scriptnotes / johnaugust.com', who: SCRIPTNOTES,
    topics: ['screenwriting', 'structure'], about: 'page count too long trim shorten length 120 pages third act recap sequence format margins',
  },
  {
    url: 'https://www.dga.org/craft/dgaq/issues/1304-fall-2013/dga-interview-david-nutter', title: 'Taking Off: the DGA interview with David Nutter', publisher: DGA,
    who: 'David Nutter, director (Game of Thrones “Red Wedding”, The X-Files, Homeland)',
    topics: ['directing', 'actors', 'scheduling'], about: 'television pilot tone storyboard rehearse locations crew prep working with writers shoot in order',
  },
  {
    url: 'https://www.dga.org/craft/dgaq/issues/1704-fall-2017/dga-interview-kathryn-bigelow', title: 'Passion Player: the DGA interview with Kathryn Bigelow', publisher: DGA,
    who: 'Kathryn Bigelow, director (The Hurt Locker, Zero Dark Thirty)',
    topics: ['directing', 'casting', 'actors', 'budget'], about: 'action improvisation audition ensemble intense scene locations digital film multiple cameras realism',
  },
  {
    url: 'https://www.dga.org/craft/dgaq/issues/0305-may-2003/under-the-influence-sidney-lumet', title: 'Under the Influence: Sidney Lumet and Network', publisher: DGA,
    who: 'Sidney Lumet, director (Network, Dog Day Afternoon, 12 Angry Men)',
    topics: ['directing', 'actors', 'lighting'], about: 'rehearsal blocking trust performance camera lighting theme change through the film final cut',
  },
  {
    url: 'https://judithweston.com/web/archive/top-10-ideas-directing-actors', title: 'Top 10 Ideas from Directing Actors', publisher: 'judithweston.com',
    who: 'Judith Weston, directing teacher and author of Directing Actors',
    topics: ['actors', 'directing', 'casting'], about: 'performance subtext line reading relationship notes to actors questions rehearsal trust result direction',
  },
  {
    url: 'https://blog.frame.io/2019/02/28/andy-weisblum-grammar-of-storytelling/', title: 'The Grammar of Storytelling: Narrative Editing with Andy Weisblum, ACE', publisher: 'Frame.io Insider',
    who: 'Andy Weisblum, ACE, film editor (Black Swan, Isle of Dogs)',
    topics: ['editing', 'visual effects'], about: 'cut assistant editor split screen versions dailies footage rules style first cut rough cut',
  },
  {
    url: 'https://cinephiliabeyond.org/interview-with-walter-murch/', title: 'An interview with Walter Murch', publisher: 'Cinephilia & Beyond',
    who: 'Walter Murch, film editor and sound designer (Apocalypse Now, The Conversation, The English Patient)',
    topics: ['editing'], about: 'rhythm pace fast cutting audience viewer clarity dailies choreography when to cut',
  },
  {
    url: 'http://filmsound.org/articles/designing_for_sound.htm', title: 'Designing A Movie For Sound', publisher: 'filmsound.org',
    who: 'Randy Thom, sound designer (Oscar winner for The Incredibles)',
    topics: ['sound', 'screenwriting', 'editing'], about: 'sound design effects silence point of view ambience ADR mix off-screen location noise hear listen',
  },
  {
    url: 'https://filmmakermagazine.com/107453-each-film-speaks-with-its-own-voice-an-interview-with-composer-nathan-halpern/', title: 'Each Film Speaks with its Own Voice: composer Nathan Halpern', publisher: FM,
    who: 'Nathan Halpern, film composer (The Rider, Minding the Gap)',
    topics: ['music', 'documentary'], about: 'score composer theme cue silence instrument temp soundtrack emotion spotting',
  },
  {
    url: 'https://filmmakermagazine.com/111613-the-set-up-three-pairs-of-dps-and-production-designers-reveal-the-creative-synergies-between-these-two-departments/',
    title: 'The Set Up: three pairs of DPs and production designers', publisher: FM,
    who: 'Sean Bobbitt and Tom McCullagh (Hunger), Andrij Parekh and Inbal Weinberg (Blue Valentine), cinematographers and production designers',
    topics: ['production design', 'cinematography', 'lighting', 'color', 'budget'], about: 'set build location palette art department aspect ratio props walls test low budget collaboration',
  },
  {
    url: 'https://www.motionpictures.org/2021/08/the-suicide-squad-production-designer-beth-mickle-on-creating-gonzo-sets/', title: 'Production designer Beth Mickle on The Suicide Squad', publisher: 'The Credits (Motion Picture Association)',
    who: 'Beth Mickle, production designer (The Suicide Squad)',
    topics: ['production design', 'color'], about: 'set dressing palette build jungle contrast big budget world building action',
  },
  {
    url: 'https://filmmakermagazine.com/104097-clothes-make-the-man/', title: 'Clothes Make the Man: costume designer Mark Bridges on Phantom Thread', publisher: FM,
    who: 'Mark Bridges, costume designer (Phantom Thread, Inherent Vice)',
    topics: ['costume', 'color'], about: 'wardrobe clothes fabric period dress supporting characters black on film',
  },
  {
    url: 'https://filmmakermagazine.com/76027-color-grading-the-kings-of-summer/', title: 'Color Grading The Kings of Summer', publisher: FM,
    who: 'Narbeh Tatoussian, senior DI colorist, Blacklist Digital',
    topics: ['color', 'editing'], about: 'grade grading colorist LUT post production workflow raw deliverables grain film look',
  },
  {
    url: 'https://vfxvoice.com/inside-the-on-set-vfx-supervisors-survival-kit-with-some-advice/', title: 'Inside the On-Set VFX Supervisor’s Survival Kit', publisher: 'VFX Voice (Visual Effects Society)',
    who: 'VFX supervisors including Robert Legato (The Lion King) and Christopher Townsend (Shang-Chi)',
    topics: ['visual effects'], about: 'VFX CGI green screen tracking markers HDRI reference on set previs plates',
  },
  {
    url: 'https://nofilmschool.com/Line-Producer-Job-Description', title: 'The Top 10 Line Producer Tips That Will Keep You Under Budget', publisher: 'No Film School',
    who: 'George Edelman, who has worked as a producer, line producer and production manager',
    topics: ['budget', 'scheduling'], about: 'line producer UPM crew hire permits parking insurance call sheet expenses wrap cost money',
  },
  {
    url: 'https://www.screenskills.com/skills-checklists/scripted-film-and-tv/assistant-directors-department/first-assistant-director-1st-ad-skills/', title: 'First assistant director skills checklist', publisher: 'ScreenSkills (UK screen industry skills body)',
    who: 'ScreenSkills, written for working first assistant directors',
    topics: ['scheduling', 'safety'], about: '1st AD assistant director script breakdown shooting schedule days Movie Magic contingency call sheet stripboard',
  },
  {
    url: 'https://www.csatf.org/production-affairs-safety/safety-bulletins/', title: 'Safety Bulletins', publisher: 'Contract Services (csatf.org)',
    who: 'Industry Wide Labor-Management Safety Committee, Hollywood’s studios and unions',
    topics: ['safety'], about: 'firearms guns blanks stunts water vehicles cars drones smoke fire animals explosives weather',
  },
  {
    url: 'https://sagaftra.org/contracts-industry-resources/workplace-harassment-prevention/intimacy-coordinator-resources/quick', title: 'Quick Guide for Scenes Involving Nudity and Simulated Sex', publisher: 'SAG-AFTRA',
    who: 'SAG-AFTRA, the US screen performers’ union',
    topics: ['intimacy', 'safety', 'actors'], about: 'nudity sex scene love scene rider consent closed set body double modesty',
  },
  {
    url: 'https://www.sagaftra.org/standards-and-protocols-use-intimacy-coordinators-0', title: 'Standards and Protocols for the Use of Intimacy Coordinators', publisher: 'SAG-AFTRA',
    who: 'SAG-AFTRA, the US screen performers’ union',
    topics: ['intimacy', 'safety'], about: 'intimacy coordinator nudity consent sex scene kiss',
  },
  {
    url: 'https://filmmakermagazine.com/107189-on-decks/', title: 'On Decks: The Art (and Necessity) of the Independent Film Lookbook', publisher: FM,
    who: 'Filmmakers and producers including Reed Morano (The Handmaid’s Tale) and Sean Baker (The Florida Project)',
    topics: ['pitching'], about: 'lookbook pitch deck mood board images investors financiers one sheet',
  },
  {
    url: 'https://www.filmindependent.org/blog/selling-drama-essential-pitch-skills-every-filmmaker-know-heart/', title: 'Selling the Drama: Essential Pitch Skills', publisher: 'Film Independent',
    who: 'Charles Howard, executive producer and pitching consultant',
    topics: ['pitching', 'screenwriting'], about: 'logline stakes protagonist goal producer meeting elevator pitch memorize',
  },
];

/**
 * Trade press, guilds and institutions a web search may bring in (Admin's
 * search provider, when one is set). Results from anywhere else are ignored.
 */
export const TRUSTED_SITES: Record<string, string> = {
  'theasc.com': ASC,
  'ascmag.com': ASC,
  'britishcinematographer.co.uk': 'British Cinematographer (BSC)',
  'icgmagazine.com': 'ICG Magazine (International Cinematographers Guild)',
  'rogerdeakins.com': 'rogerdeakins.com',
  'dga.org': 'Directors Guild of America',
  'wga.org': 'Writers Guild of America West',
  'wgaeast.org': 'Writers Guild of America East',
  'sagaftra.org': 'SAG-AFTRA',
  'producersguild.org': 'Producers Guild of America',
  'csatf.org': 'Contract Services (csatf.org)',
  'screenskills.com': 'ScreenSkills',
  'bfi.org.uk': 'BFI',
  'bafta.org': 'BAFTA',
  'oscars.org': 'Academy of Motion Picture Arts and Sciences',
  'afi.com': 'American Film Institute',
  'johnaugust.com': 'Scriptnotes / johnaugust.com',
  'filmindependent.org': 'Film Independent',
  'sundance.org': 'Sundance Institute',
  'filmmakermagazine.com': FM,
  'motionpictures.org': 'The Credits (Motion Picture Association)',
  'filmsound.org': 'filmsound.org',
  'asoundeffect.com': 'A Sound Effect',
  'vfxvoice.com': 'VFX Voice (Visual Effects Society)',
  'cinemontage.org': 'CineMontage (Motion Picture Editors Guild)',
  'judithweston.com': 'judithweston.com',
};

/** The publisher's name when the address is on a trusted site, else null. */
export function trustedPublisher(url: string): string | null {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [site, name] of Object.entries(TRUSTED_SITES)) if (host === site || host.endsWith(`.${site}`)) return name;
  return null;
}
