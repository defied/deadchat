# DeadChat

AI-powered chat application with real-time messaging, file sharing, and integrated AI assistants powered by Ollama.

## Quick Start

```bash
# Install backend dependencies
cd backend && npm install

# Install frontend dependencies
cd ../frontend && npm install

# Copy and configure environment
cp .env.example .env
# Edit .env with your settings

# Start development servers
npm run dev
```

## Using DeadChat

| Page | Path | What it's for |
|---|---|---|
| Chat | `/chat`, `/chat/:id` | Chat with local models. Pick an agent and a model per chat; attach images (vision models) or text/code files; reasoning from thinking models is shown collapsed; **Stop** keeps the partial reply. |
| Agents | `/agents` | Saved system prompts. "Can use tools" agents run a plan → tool → observe loop (image/video generation, backend checks). |
| Generate | `/generate/create`, `/generate/gallery` | Images and video. Local models on the GPU box (Z-Image Turbo, Qwen-Image 2512, FLUX.2 [dev], Wan 2.2, LTX-2.5) or hosted ones (Seedance 2.5, Wan 3.0, Kling 3, Google Omni Flash, MiniMax H3, Luma Ray 3, Nano Banana 2.1, GPT Image 2.5, Seedream 5.0, FLUX.2 [max], Ideogram 4.5, Recraft V4.1). Prompts are refined by the local LLM; images can be vision-checked and retried; any image can be animated. |
| Studio | `/studio` | Characters: portraits and cloned voices. |
| API access | `/tokens` | Tokens and copy-paste setup for Claude Code, OpenAI-compatible tools and the Ollama API. |
| Admin | `/admin/:tab` | Users, models, agent library, usage, pricing, Ollama live stats, ComfyUI. |

The default chat model is `OLLAMA_MODEL` (currently `qwen3.8:27b`) unless an admin picks one in Admin → Models. Web chats use a 32k context window by default (`CHAT_NUM_CTX`) so a 27B model stays fully on a 24 GB GPU; set `num_ctx` per model in Admin → Models to override.

### Media generation

Every image/video job runs on ComfyUI (`COMFYUI_URL`). The model list lives in
`backend/src/services/media/catalog.ts`; each entry fills parameters into an official ComfyUI template stored in
`workflows.json` (ComfyUI's own API-format export — see `ComfyUI-Installs/README.md` on the GPU box).

* **Local models** need only their weights in ComfyUI's models folder; Admin → Media shows any missing files.
* **Free daily (Cloudflare Workers AI)**: FLUX.1 schnell / FLUX.2 [klein] / FLUX.2 [dev] on Cloudflare's free
  10,000-neuron daily allowance (00:00 UTC reset), no GPU needed. Connect an account ID + Workers AI token in
  Admin → Media; DeadChat tallies estimated usage and stops before the allowance runs out.
* **Free sites** (Generate → Free sites): Dreamina (Seedance 2.5), Google Flow (Veo), Kling, PixVerse, Firefly,
  Gemini, Bing, Leonardo, Krea, Recraft, Ideogram… These only offer free credits in their own web apps, so DeadChat
  refines the prompt for the site's model, copies it and opens the site; results can be imported back into the gallery.
* **Hosted models** (closed weights such as Seedance 2.5) run through ComfyUI's partner API nodes and are billed
  to a comfy.org API key, set in Admin → Media and stored encrypted with `SECRETS_KEY` (set it in production).
* Jobs: refine prompt (local LLM) → upload start image → generate → for images, optional vision check that
  rewrites the prompt and retries up to 3 times, keeping the best result. Local jobs unload Ollama first.
* API: `GET /api/generate/models`, `POST /api/generate/jobs`, `POST /api/media/upload`; agents use the
  `generate_image` / `generate_video` tools.
* Checks: `npm test` (graph construction for every model) and
  `npx ts-node --transpile-only scripts/validate-workflows.ts` (validates all graphs against a live ComfyUI without billing).

## Docker Compose

```bash
cd deploy/docker
docker compose up --build
```

The frontend will be available at http://localhost:8080 and the backend API at http://localhost:3000.

## Helm Deployment

```bash
# Install to Kubernetes cluster
helm install deadchat deploy/helm/deadchat

# Install with custom values
helm install deadchat deploy/helm/deadchat -f my-values.yaml

# Or apply raw manifests
kubectl apply -f deploy/k8s/
```

## Multiple Ollama Backends

Set `OLLAMA_BACKENDS` to list several Ollama servers, e.g.
`gpu-box=http://192.168.0.106:11434,mac=http://192.168.0.29:11434`. The first is the primary (the admin URL override changes it); without the variable, `OLLAMA_URL` is the only backend.

- **Per chat:** when more than one backend is online, the chat header shows a backend picker. Switching backend resets the chat to that backend's default model.
- **Different models per backend:** each backend lists its own models. Admin → Models → *Ollama backends* sets each backend's default model (e.g. an MLX model for a Mac); the primary falls back to the global default.
- **Offline backends:** each backend is probed every 10 s. If a chat's backend is offline and another is online, the reply comes from the online one, keeping the chat's model if that backend has it and otherwise using its default; the chat shows a notice.
- **Outside chats:** admin tools use the primary while it's online, else the first online backend; `?backend=<id>` on `/api/ollama/*` targets a specific one. Public API calls go to an online backend that has the requested model, and `/api/tags` and `/v1/models` list models from every online backend.
- **API model fallback:** when no online backend has a generation request's model (`/api/chat`, `/api/generate`, `/v1/chat/completions`, `/v1/completions`, `/v1/messages`), the first online backend's default model answers instead, and the response carries `X-DeadChat-Model`. Requests with images only fall back to a default that can read images; otherwise they get a 400. Embedding and `/api/show` requests are never substituted. Every routed response carries `X-DeadChat-Backend`.

| Variable | Default | Meaning |
|---|---|---|
| `OLLAMA_BACKENDS` | empty (`OLLAMA_URL` only) | `id=url` pairs, comma-separated; first is primary |
| `OPENAI_BACKENDS` | empty | OpenAI-compatible servers (e.g. LM Studio), `id=url` pairs (`/v1` added if no path). Requests for a model one of them serves go there: the public `/v1/models`, `/v1/chat/completions` and `/v1/completions` (`X-DeadChat-Backend` names it) and chats in the chat page (without tools/agent mode). Its models appear in the chat model picker. Other requests go to Ollama as before. For models Ollama runs badly, such as Andy-4.2. |
| `LMSTUDIO_PIN` | empty | LM Studio models DeadChat keeps loaded, `model=context` pairs (`andy-4.2=16384`), checked every `LMSTUDIO_PIN_INTERVAL_MS` (60000). LM Studio sets a model's context window when it loads it, so DeadChat loads every LM Studio model it sends a request to with the context it would give it on Ollama: Admin → Models `num_ctx`, else the pin's value, else `CHAT_NUM_CTX`. A model loaded with a smaller window is reloaded. |
| `LMSTUDIO_KEEP_OLLAMA` | empty | When LM Studio can't load a model (usually a full GPU), DeadChat unloads Ollama models on the same host, largest first, and retries; the Ollama models listed here (`a,b`) are never unloaded. Unloading only frees memory. |
| `OLLAMA_HEALTH_INTERVAL_MS` | `10000` | How often each backend is probed (`/api/tags`) |
| `OLLAMA_HEALTH_TIMEOUT_MS` | `3000` | Probe timeout |
| `OLLAMA_FAIL_THRESHOLD` | `2` | Failed probes in a row before a backend is offline |
| `OLLAMA_RECOVER_THRESHOLD` | `2` | Good probes in a row before it's online again |

Use IP addresses rather than `.local` names: pods can't resolve mDNS. A Mac's Ollama must listen on the network (`launchctl setenv OLLAMA_HOST 0.0.0.0`, then restart Ollama).

### Pausing a machine

**Admin → Pause PC / Pause Mac** (top of every Admin tab) frees a machine's GPU for other work. Services are grouped by host, so pausing the PC covers its Ollama, LM Studio, ComfyUI, speech and medical models.

- **On pause:** running replies and local renders are cut off, every model is unloaded, and the card shows what's still loaded and the GPU memory in use. Work that can't be stopped part-way (a hosted render you're billed for, a speech line, a medical model run) finishes first. The pause survives restarts and deploys.
- **While paused:** nothing fails. Chats, renders and background work wait, and a banner on every page says so. Work stays with its machine: it doesn't move to the other one, but you can pick the other backend for a chat. UFO meaning-based searches match words instead.
- **On resume:** everything carries on by itself. Replies and renders that were cut off start over.
- **API clients** get `503` with `code: "gpu_paused"` and `Retry-After` (`overloaded_error` on `/v1/messages`) instead of a held connection.
- It only covers DeadChat: a program that talks to Ollama on that machine directly can still load a model.

In code, anything that uses a model goes through `gpuFetch()` or `whenRunning()` in `backend/src/services/gpuPauseState.ts`.

## Social Media (AI influencers)

The **Social Media** tab creates AI influencer projects with a step-by-step wizard:

- **Photo & video personas:** ground rules → persona → look → portfolio → posting plan → accounts → launch. Looks and portfolio images are generated on the local ComfyUI models. You approve a look, and its description and seed are reused for every image afterwards. Approved images can be animated with the local image-to-video model.
- **Text & commentary personas:** ground rules → persona → topics & sources → posting plan → accounts → launch. Every post is researched and fact-checked: stories come from RSS feeds and web search, and can optionally be informed by what people are posting on Bluesky. The draft uses only facts from trusted sources. Each factual claim must be supported by N independent trusted domains (2+ for political content) and contradicted by none, or the post is blocked.

**Rules enforced in code** (`services/influencers/compliance.ts`), whatever the automation settings say:

- The persona is invented, a stated adult of 21 or older, and never aimed at minors. Image prompts that hint at a minor, a real person's likeness or sexual content are refused. A project's content level is safe for work (default), tasteful implied nudity (framed so nothing private shows, marked sensitive on Bluesky and Mastodon), or explicit. Explicit projects allow adult nudity and sex between consenting adults but never publish anywhere; they need a persona aged 25+, refuse youth-coded words, non-consent, incest and real likenesses, and vision-check every image for anyone who could look under 21.
- Every bio says the account is AI. Images sent to Instagram and Threads carry the IPTC AI source tag, which Meta reads to add its AI label, and each platform's own AI label is part of its setup checklist. Posts no longer carry an `#AIgenerated` hashtag.
- Posting is capped at 6 posts a day, at least 60 minutes apart.
- Posts may only link the verified sources. Political posts may not @-mention people, and election logistics need an official government source.
- Every post also goes through an LLM policy review before it can be approved.
- Posts wait for approval unless *auto-publish* is on. Even then, anything that fails a check is held.

**Platforms:** five publish automatically through their official APIs, using credentials you create for your own accounts:

| Platform | Credential | Notes |
|---|---|---|
| Bluesky | App password | Images only (≤1 MB, resized automatically) |
| Mastodon | Access token | Images and video |
| Instagram | Long-lived access token from a Meta app with *Instagram API with Instagram login* | Professional account; you are an Instagram tester on the app, so no App Review. Needs an image or video. Images are converted to JPEG and cropped into 4:5–1.91:1. Single posts, Reels and carousels (up to 10) |
| Threads | Long-lived access token from the *Threads API* use case | You are a Threads tester on the app. Text, image, video and carousels |
| YouTube | Google OAuth client ID + secret, then **Connect with Google** | Videos only. Uploaded public with *altered or synthetic content* set. Set the consent screen to *In production*, or Google revokes access after 7 days |

Meta tokens are renewed automatically about once a week (they expire after 60 days unused). TikTok and X are prepared for you to post and then mark as posted: TikTok keeps API posts private until it audits the app, and X charges per API post.

**`PUBLIC_URL`** must be DeadChat's public https address (e.g. `https://deadchat.example.com`). Instagram and Threads download each image or video from a signed link under `/api/public/media/` that expires after 6 hours, and Google redirects YouTube sign-ins to `PUBLIC_URL/api/oauth/youtube/callback` (add that as an authorised redirect URI on the OAuth client).

**Setup:** text personas need a web search provider. Set `SEARXNG_URL` (recommended: self-hosted SearXNG) or `BRAVE_SEARCH_API_KEY`, or enter one in the wizard as an admin. The automation runs in the worker process (`RUN_WORKER`) and checks every minute.

## Screenplay

**Create → Screenplay** is a script editor in industry format (Final Draft / Fountain conventions) with an AI storyboard beside it. The AI never writes or changes the script.

- **Writing:** Scene Heading, Action, Character, Parenthetical, Dialogue, Transition, Shot, General and Centered elements. Enter moves to the usual next element, Tab / Shift-Tab change the element, Cmd/Ctrl+0–8 pick one directly, and scene headings, character names and transitions autocomplete. Undo/redo, scene numbers, page estimates and autosave are built in. Import and export Fountain and Final Draft (`.fdx`), and print or save a PDF with standard margins.
- **Shots:** pin a shot to a scene heading or action line and pick a shot type. DeadChat renders an example frame from that part of the script, its characters, the set plan and any reference images. When you revise the section, the frame re-renders once your edit settles, with the same seed, so the picture changes where the words did. Add a music cue to a shot and a short ACE-Step sketch plays from the card.
  - **What re-renders by itself:** only a change to the text of a shot's own script block (once your edit settles). Other changes mark the shot out of date and wait for its **refresh** button: the shot box (type, lens, seconds, music, adjustment notes), character profiles, the set plan, references and style. **Render now** refreshes every shot. **Re-roll** renders a new take straight away.
  - **Adjustment notes:** a list on each shot ("warmer light", "lower camera", "no car in the background"). Each note can be switched off without deleting it. On refresh, the chat model rewrites the frame's prompt to follow the notes that are on; a note wins where it conflicts with the script-built prompt. If the model fails, the notes are added to the prompt as written. The script is never changed.
  - **Hover:** hovering a shot highlights its script block, and hovering a script line highlights its shot.
  - **Lock:** the padlock on a shot keeps its frame and music exactly as they are. Nothing re-renders, not even when its script changes, on Render now, or on Re-roll, until you unlock it.
  - **Extras:** when the action mentions unnamed people (a crowd, waiters, passers-by), the prompt describes them as unrelated strangers with their own faces and clothes, so they don't copy a named character's look or outfit.
- **Scene numbers and new drafts:** **Lock scene numbers** (Script toolbar) keeps every scene's number for good; scenes added later are numbered around them (12A, A1). Locked numbers are exported to and read from Fountain and Final Draft. **Import over this script** matches the new draft to the old one scene by scene and line by line, so shots, comments, the breakdown and the schedule stay with their scenes.
- **Breakdown tab:** what each scene needs on the shoot day.
  - Set, day or night, length in eighths of a page, cast and props come from the script itself and change as you write. A character who is only heard (V.O.) isn't counted as on set.
  - Highlight words to tag extras, stunts, vehicles, wardrobe, effects and so on. **Suggest what's needed** has the local model read the script and suggest tags and a one-line summary per scene; you accept or dismiss each. It skips scenes that haven't changed, and never repeats a suggestion you answered.
  - **Everything needed** lists each item with its scenes; rename it everywhere, or merge two. Prints breakdown sheets.
- **Schedule tab:** a stripboard of shoot days.
  - **Build schedule** groups scenes by location, day work before night work, and fills days up to your page and hour limits. Drag strips to change it, or use the day menu on each strip. New scenes wait under **Not placed**.
  - Each card has a box for its minutes to shoot. It's never filled in for you, and stays highlighted until it has a value. Day totals and the hour limit count the minutes entered so far.
  - Warns about days over your limits, cast who aren't available, and a daylight start straight after a night finish.
  - **Cast days** is the Day Out of Days: start, work, hold and finish for each cast member. Prints the schedule and the cast days.
- **Sound tab:** describe what you want ("a storm hitting an old lighthouse, a distant foghorn, something mournful on cello"), or point it at a shot, a scene or the whole script.
  - The local model splits the request into separate sounds (ambience, effects, foley, music) with search terms.
  - The gatherer searches free libraries only: the Internet Archive, and Freesound, Wikimedia Commons, Jamendo and ccMixter through Openverse. No API keys needed.
  - Each sound gets a collection of up to 10 candidates, ranked by match, licence freedom and length. Listen in place, then **Keep** one for a shot or the library.
  - By default you only see sounds you can change and use commercially (CC0, public domain, CC BY, CC BY-SA). "Include non-commercial" adds NC sounds for private pitches. "No derivatives" sounds are never offered, since we trim and mix.
  - Credits for sounds that need them are kept, can be copied, and are printed in the pitch document.
  - A shot's box shows its sounds and has a **Find sounds** button.
- **Generate shots / Clear shots** (Script toolbar):
  - **Generate shots:** the local model breaks each scene that has no shots into a shot list (where shots start, type, length, lens, a short note), scene by scene with progress. If the model is down, it uses a simple rule-based breakdown. It can pause frame renders so you can review first.
  - **Clear shots:** removes all shots except locked ones.
  - Each is one Undo step. The script itself is never changed.
- **Shot box:**
  - **Images:** add an image to the shot, or pick one from References. Its look steers the frame, or **Use as frame** shows it instead of rendering one.
  - **Sounds:** add kept sounds from the library with a volume each, take them off, or **Find sounds**.
- **Speaking voices** (Characters → Speaking voice): record or upload a 6–30 second sample, or use a Studio character's voice.
  - **Voice the dialogue** (Pitch → Rip reel) speaks every line through the local speech service (XTTS-v2, `tts-service` on the GPU box).
  - Lines are re-made only when the words or the voice change. XTTS-v2 is licensed for non-commercial use.
- **Animatic** (Pitch → Rip reel → Play animatic): every shot in script order for its length (longer if its spoken lines need it), with dialogue as subtitles and spoken in each character's voice, its kept sounds and its music cue underneath. Storyboard frames in the rip reel also bring their shot's sounds along.
- **Pitch tab:** a logline plus three parts, all written by you (no AI).
  - **Rip reel:** upload clips (MP4, WebM, MOV), stills and a soundtrack, or add storyboard frames.
    - Set in and out points, hold times and on-screen captions, and reorder.
    - Play it full screen with an optional title card and end card. Clips from other films are for private pitching only.
  - **Director's vision:** a statement plus tone, look, sound, themes, audience, "why now", comparables, and a mood board picked from your reference images.
  - **Treatment:** a prose editor with Markdown preview and word count. It can insert your scene headings and characters to write under.
  - **Pitch document:** prints the cover, vision, mood board and treatment, or saves them as a PDF.
- **Character names:** cues autocomplete from the Characters tab and from anyone already speaking. Names also complete mid-line in action and dialogue (Enter, Tab or → accepts). A name that speaks but has no profile gets a placeholder profile in the Characters tab. Editing a placeholder keeps it; an untouched placeholder disappears if its cue was a typo you fixed.
- **Characters:** build out each character (human or not), refine a visual description, and generate reference photos. Appearance and wardrobe go into every shot the character is in; voice-over and off-screen cues don't put them in frame.
- **Set plan:** a top-down plan per scene with the cast, one camera per shot, lights and set pieces. Moving them changes the frame's staging (who's in frame and where, shot size, facing, camera height, light direction).
- **References:** upload photos for the whole script, a scene or a shot. They're described by the vision model, and that look is folded into the matching frames.

Music needs the ACE-Step checkpoint on the GPU box: `ace_step_v1_3.5b.safetensors` in `ComfyUI/models/checkpoints` (from Comfy-Org/ACE-Step_ComfyUI_repackaged).

### Assistant

**Assistant** in the screenplay header answers filmmaking questions and collects ideas for improving the section. View access is enough, and each member's chat is private to them.

- **Cinema models only.** It runs on the cinematography model in **Admin → Media** (ShotVL) and refuses to use anything else. The accepted families are in `backend/src/services/screenplay/assistant/cinemaModel.ts`.
- **Its own answer first**, from what the model knows, labelled as its own.
- **Then who backs it up.** DeadChat opens pages by or with working professionals (`assistant/library.ts`), numbers their sentences, and the model can only point at those, so a quote is always copied from the page. With nothing to quote, it links the professionals on the subject.
- **Web search** when the question is about something recent, the model isn't sure, or the library has nothing: guild and trade sites first, then the search engine's order. It uses the in-cluster SearXNG (`ASSISTANT_SEARXNG_URL`), or the Social Media research provider. PDFs aren't read.
- **Shop sidebar.** Books, audiobooks and courses that fit the question, from a hand-checked list (`assistant/shelf.ts`), open beside the chat. Links earn a commission once the affiliate ids are filled in under **Admin → Screenplay ideas**, and are then marked "Paid link"; without an id they're plain links. Commission never affects what is picked. Book ratings come from Open Library, weekly.
- **One limit: it creates no multimedia.** That is in its instructions (the "Cinema advisor" film agent); nothing filters questions by their wording, and it has no tool to make media with. Otherwise it answers what it's asked, including math and recommendations.
- **Calculator.** The model can send sums to a general calculator (`assistant/calculator.ts`) and writes its answer from the results. Wrong sums in an answer are sent back once, then flagged.
- **Ideas.** It asks each member for one a day after they start, then at most every two weeks. Review them in **Admin → Screenplay ideas** ("Copy for Claude" gives Markdown), or with an admin's API token: `GET /v1/screenplay-feedback?status=new&format=md` and `PATCH /v1/screenplay-feedback/:id` with `{status, note}`.

## Medical cases

**Create → Medical cases** brings a case's evidence together and presents it with drill-down.

- **Evidence:** drop in files or whole folders.
  - DICOM: single images, ultrasound and angiography **cine loops**, CT/MRI series (slices are stacked into one scrollable item, ordered by position) and PDFs embedded in DICOM.
  - Photos, videos, PDFs, text and CSV lab exports.
  - Patient names, IDs and birth dates in DICOM headers are not kept. Text burned into images is, so each image has a "cover top" band for presenting.
  - Compressed DICOM previews support uncompressed, JPEG baseline and RLE. JPEG-LS, JPEG 2000 and MPEG-in-DICOM are stored and downloadable but not previewed yet.
- **Profile (optional):** demographics with BSA, presentation, history, medications, vitals, labs with trend charts (paste from a spreadsheet), a timeline, the clinical question and teaching points.
- **Overview:** the case at a glance (summary, timeline, evidence by category, lab trends, background). Every card opens a full viewer with notes and details; ← / → move through the case. Loops play with frame step, speed and brightness/contrast; stacks scroll with the mouse wheel.
- **Present:** full-screen slides (title, summary, background, each piece of evidence, labs, take-home points). ← / → move, N toggles notes, G shows all slides.
- **AI notes and summary:** optional drafts from the local Ollama model (images and sampled loop frames need a vision model, e.g. a medical one like Lingshu). They're labelled as drafts and editable. These are presentation aids, not diagnostic tools.
- **Sharing:** the owner shares a case with other members as **Can view** or **Can edit**. The case shows up in their list marked "shared by …".
  - **Viewers** see everything (profile, evidence, frames, analyses, the presentation) but can't change anything.
  - **Editors** can also change the profile and evidence, upload files and run analyses.
  - **Owner only:** deleting the case and changing who it's shared with. Admins have owner access.
  - **Leaving:** members can remove a shared case from their own list.
  - **Section access:** a member needs the Medical cases section to open it, and the share dialog flags anyone without it.
- **Full analysis** (in an item's drill-down): reviews **every frame** of a loop, stack, video or image.
  - **Pipeline dropdown:** General, Pediatric echo, Adult echo, Cath angiography, Cardiac MRI or CT. One is suggested from the DICOM modality and patient age, or from a first look at a frame when there's no metadata.
  - **Frame review:** a vision model (Qwen3-VL 32B recommended; any installed vision model works) reviews windows of 8 consecutive frames and returns timed observations. Clicking one jumps the viewer to that frame. Videos are read frame by frame in the browser first (up to 1,500 frames).
  - **Specialist models** run on the GPU box's [med-service](deploy/gpu-box/med-service/README.md) (PanEcho now; EchoAI-Peds, CineMA and TotalSegmentator listed but not ready). "Skip specialist models" runs only the frame review and report, and is the default when the service is offline.
  - **Combined report:** merges everything, naming which model reported each finding and where the models disagree.
  - **Timing:** each stage shows progress, elapsed time and an estimate (this run's pace, then earlier runs, then defaults). Runs can be canceled and resume after a restart. The model stays loaded during a run and is unloaded afterwards so ComfyUI gets the GPU back.

## UFO files

The **UFO files** tab (`/ufo`) turns the released government UAP/UFO records (war.gov/ufo batches,
National Archives collections) into searchable, cross-linked cases. Each case field shows the quote
and page it came from. If the quote isn't in the transcript, the field is marked unverified.

**Pipeline** (`deadchat-ufo-worker`, its own Deployment, queue in Postgres):

1. Scan the data folder and hash each file; identical files are kept once.
2. Split documents into pages. A PDF page uses its own text layer when it has one; anything else is
   OCR'd with `UFO_OCR_MODEL`.
3. Pick the pages that look like sightings (closer to example reports than to example paperwork, or
   wording like "saw a light") plus their neighbours; the likeliest documents go first. The rest stay
   searchable, and **Read skipped pages too** in the tab sends them later. `UFO_RELEVANCE_MARGIN`
   (default -0.02, lower keeps more) tunes it; `UFO_EXTRACT_ALL_PAGES=true` turns it off.
   Then extract incidents with `UFO_EXTRACT_MODEL` (thinking off unless `UFO_THINKING=true`), check every quote against the page, and convert local
   times to UTC.
4. Embed pages and cases with `UFO_EMBED_MODEL` for meaning-based search.
5. Link cases across documents. *same incident* means same day, within 150 km, with loosely similar
   descriptions. *similar* means closely similar descriptions.
6. Check the sky at the case's time and place: Moon, planets and bright stars, plus which of them
   lie near a reported bearing.
7. Describe videos and photos with `UFO_VISION_MODEL`, and track objects in videos with
   [`ufo-vision`](deploy/gpu-box/ufo-vision/README.md), which runs in the cluster (camera motion removed).
8. Match files to the government's index and compare the documents' text (`UFO_SIMILAR_FILE_MIN`,
   default 0.85). Neither uses the GPU.

**Videos and their reports.** `backend/src/services/ufo/catalogData.json` holds the war.gov/UFO index: titles,
dates, places and which video goes with which report. 41 of its 137 videos have an official pairing.
For the others the tab lists *possible* reports, from the same year and place, marked as leads. An
agent or a person can link two files with a reason. The November and December 2026 releases have
titles but no pairings. To rebuild the index after a new release, see
`backend/scripts/build-ufo-catalog.py`. Source data is US public domain; some titles come from the
[SkyLens PURSUE index](https://github.com/skylensspace/pursue-uap-dataset) (CC BY 4.0).

**Graph.** Links cases, documents, videos, photos, places and object types, worked out from the
database on request and refreshed every 20 seconds. Line style shows how firm a link is: stated in the
records, probably the same incident, similar by AI comparison, or only possible. Click an item for the
reasons.

**Agents.** **Ask the agents** opens a chat beside any part of the tab. Pick up to three agents, which
answer in turn, and a model; only models that can use tools are offered, and LM Studio models can't be
used here. Agents get the MCP tools below except `pipeline_control`. Their citations open the case,
page or video, one that doesn't exist is marked, and `show_graph` moves the graph. Six agents come with
it; add your own on the Agents page with **For the UFO files** ticked. These chats are kept apart from
the Chat page.

Every model call goes through deadchat's own gateway (`/api/chat` for Ollama models with a
`UFO_NUM_CTX` window, default `CHAT_NUM_CTX`, so they stay on the GPU; `/v1` for LM Studio and embeddings),
pinned to the GPU box with `X-DeadChat-Backend: gpu-box` (any API client can pin a backend this way;
a pinned request never fails over or swaps in another model). Calls are marked
`X-DeadChat-Priority: batch`, which makes them wait while anyone is chatting (and for 20 s after,
`BATCH_QUIET_MS`), while a ComfyUI render runs, or while a screenplay AI call holds the GPU.
Interactive requests never wait on batch work. Pause and resume from the tab, or through MCP.

**One-time setup**

1. Put the downloads, unzipped, in `/home/Media/Projects/UFO` on the node (192.168.0.8). Subfolders become
   collection names, e.g. `war.gov/release-09/`, `nara/rg-615/`.
2. Nothing else to create: on its first sync ArgoCD runs the `ufo-secret-maker` job, which makes
   `deadchat-ufo-secret` (random Postgres password, database URL, and an internal token the worker
   uses to call the gateway). It never changes an existing secret, because the database on disk
   was set up with that password. The database lives in `/opt/deadchat-ufo/postgres` on the node and
   survives restarts and redeploys. To start over, delete that folder **and** the secret.
   Rendered page images and video frames are cached in `/home/service-configs/deadchat-ufo-cache`, up to
   `UFO_CACHE_MAX_GB` (default 50, 0 = no limit); they are safe to delete.
3. Check: `kubectl -n deadchat get secret deadchat-ufo-secret` and
   `kubectl -n deadchat get pods -l app.kubernetes.io/name=ufo-postgres` (Running, 1/1).
4. Models: nothing to do. Every pipeline call is pinned to `UFO_BACKEND` (`gpu-box`), so it never
   falls back to the Mac or to a substitute model. The worker checks its models there every 15
   minutes and pulls any that are missing; model work waits (it doesn't fail) until they're ready,
   and the tab shows what it's waiting for. To use a dedicated OCR model in LM Studio instead
   (dots.mocr, olmOCR-2, PaddleOCR-VL), load it there and set `UFO_OCR_MODEL` to its id.
5. Video tracking runs in the cluster (`ufo-vision`, CPU only); nothing to install.
6. Open **UFO files** and press **Scan for new files**.

Admins see the tab automatically. For other users, assign it under Admin → Users.

**MCP server.** `POST /mcp` (Streamable HTTP) offers the same data to Claude Code, Claude Desktop
and other MCP clients. Sign-in is a deadchat API token whose owner has the UFO files tab:

```bash
claude mcp add --transport http deadchat-ufo https://deadchat.deadplanet.net/mcp \
  --header "Authorization: Bearer dc_live_..."
```

Tools: `search_cases`, `get_case`, `similar_cases`, `search_documents`, `get_page`, `check_sky`,
`list_media`, `compare_trajectories`, `link_cases`, `link_files`,
`get_connections`, `find_items`, `get_file`, `show_graph`, `pipeline_control`, `ufo_status`.

Adding it as a **custom connector on claude.ai** needs OAuth, which deadchat doesn't serve yet.
Clients that can send a header (Claude Code, Claude Desktop through `mcp-remote`) work today.

**Tests:** `npm test` runs the pure tests. To also run the full pipeline against real Postgres with
fake models, point `UFO_TEST_DATABASE_URL` at a disposable pgvector database. The test drops its
`public` schema.

## Passwords

Anyone can change their own password with the key icon by their name in the sidebar (`/account/password`). Browsers' password managers find it through `/.well-known/change-password`. Changing it signs that account out everywhere else. New passwords need at least 8 characters and can't be the username.

When an admin creates a user or resets a password, the person is asked to choose their own password at their next sign-in. Until they do, they see only that screen and the API refuses everything else. The admin can untick this option in either form.

## Section permissions

Admins choose which sections each user can use under **Admin → Users → Edit**: Chat, Agents, Generate, Studio, Social Media, Screenplay, Medical cases and API access. "All sections" (the default, and what existing users have) includes sections added later. Admins always have everything.

Hidden sections disappear from the menu, and the server refuses their API calls (`403`, `code: tab_forbidden`), including chat over the WebSocket. API tokens only work for users with **API access**. Shared plumbing (jobs, media, uploads) stays available to every signed-in user, and Screenplay and Studio can still use the generation endpoints they need. Changes apply on the user's next request; they don't need to sign out.

## Default Credentials

- **Username:** admin
- **Password:** admin123

Change these immediately after first login.

## Public API

DeadChat exposes three API surfaces under API-token auth (`Authorization: Bearer dc_live_...`):

| Surface | Path | Notes |
|---|---|---|
| Ollama-native | `POST /api/chat`, `/api/generate`, `/api/tags`, ... | Pass-through to upstream Ollama |
| OpenAI-compatible | `POST /v1/chat/completions`, `/v1/completions`, `/v1/embeddings`, `GET /v1/models` | Pass-through |
| Anthropic-compatible | `POST /v1/messages` | Translates to/from Ollama; supports streaming + tool use |

### Claude Code / Anthropic SDK

```bash
export ANTHROPIC_BASE_URL="https://deadchat.deadplanet.net"
export ANTHROPIC_AUTH_TOKEN="dc_live_..."
export ANTHROPIC_MODEL="qwen3.8:27b"   # any model exposed by your Ollama
claude
```

Limitations of the Anthropic-compat layer: image content blocks are dropped,
prompt caching headers (`cache_control`) are accepted and ignored, no
`/v1/messages/count_tokens` endpoint, and tool-use quality depends on the
underlying Ollama model.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, TailwindCSS
- **Backend:** Node.js, Express, TypeScript, SQLite
- **AI:** Ollama (local LLM inference)
- **Real-time:** WebSockets
- **Deployment:** Docker, Kubernetes, Helm
