# RXTrack

> **Living document.** This file describes what IS built. Any change to the
> stack, data model, Cloud Functions, screens, env vars, or roadmap status
> updates this file in the same commit as the code. If it disagrees with the
> tree, this file is the bug.
>
> Last verified against the tree: 2026-12-17

RXTrack is a personal medical-school study app: lectures and their learning
objectives go in, and the app drives the study loop around them — pre-reads,
lecture study rounds, objective-linked question practice, timed exams,
miss tracking, calibration, and readiness reporting against school exams.

Deployed on Vercel (project `rxtrack`). Single user/owner; Google sign-in.

## Stack

| Layer | What |
|-------|------|
| UI | React 19, Vite 7, Tailwind 4, lucide-react |
| Backend | Firebase — Auth (Google), Firestore, Storage, Cloud Functions (Node 22) |
| AI — question prep | llm-bridge on `127.0.0.1:4319`: Ollama Cloud **DeepSeek** first → **Gemini 3 Flash** (bridge `gemini-api`, ~5 s a call) → Codex (never for exam launches) → **Claude CLI** on the subscription (bridge `claude`, advertised in `fallbackWriters` when `LLM_BRIDGE_BACKENDS` includes it; ~6–10 s for a short call) → OpenRouter/OpenAI when keyed. Local Ollama is only used when the bridge advertises it (`LLM_BRIDGE_QUESTION_LOCAL_FALLBACK=on`; off by default because it takes ~2 minutes a call). Any provider error except a cancel moves on to the next route (since 2026-12-05; before, an unrecognised error such as an HTTP 400 or unknown model stopped the chain); the last error shows only when every route has failed. See [Question generation](#question-generation). |
| AI — other calls | llm-bridge first, then the `aiComplete` Cloud Function (Anthropic / Gemini, keys server-side) |
| OCR | Gemini 3 Flash (via `geminiOcr` function) → native pdftotext → local Marker server → Datalab (via `datalabConvert`) → Mistral OCR |
| Tests | Vitest + jsdom; `@firebase/rules-unit-testing` for rules |

Supabase is **retired**; its migrations, edge function, migration scripts and client package
were removed, and the Firebase data layer formerly named `src/supabase.js` is now
`src/firebaseData.js` with `…Cloud` function names (2026-11-24).

## Architecture

The original monolith (`App.jsx`, `Tracker.jsx`, and later `DeepLearn.jsx`) has been fully
removed. Everything boots through one shell:

```
src/main.jsx            → lazy-loads src/shell/Shell.jsx (only entry point)
src/shell/              app chrome: Shell, Header, Sidebar, TabBar, admin screens, background jobs
src/shell/features/*    feature surfaces (may not import legacy top-level components — enforced by ESLint)
src/shell/hooks/        store-backed React hooks
src/shell/logic/        pure UI logic
src/engine/             pure study/question engine (mastery, calibration, question contracts,
                        objective mapping, school alignment, readiness, …) — unit-tested
src/stores/             one typed module per shared key: read() / write() / subscribe(),
                        local cache + Firestore sync (base.js, cloudBase.js)
functions/index.js      Cloud Functions
```

### Screens

Top tabs (`src/shell/TabBar.jsx`):

| Tab | Feature dir | What |
|-----|-------------|------|
| Today | `features/today` | one header line (date · exam countdown · day type), the planned week calendar (see Review spacing; the calendar, header and day queue follow the personal study day from `studyDay.js`, which for Louis's account rolls over at 4:00 a.m., so late-night work counts toward the previous day; the today column shows the plan frozen that morning with ✓ on finished items and a "done/planned" count, using the same done rule as Today's plan — `queueItemDone`: a first pass, new or catch-up, is done only when every objective part has been answered once; a review pass is done once every objective has been answered correctly today; a review without a pass record, or a lecture with no objectives, is done once checked or quizzed today), then one card with tabs Today's plan (`TodayPlan.jsx`: today's calendar column as one queue with Start/Continue, reviews open the lecture and start its auto-sized next quiz at once (the same `nextLectureQuiz` plan as the Practice panel button; the button reads "Quiz N" when today's pass is known, else "Quiz"): today's pass on the objectives not yet answered correctly today (weakest first, at most 10 a quiz), else saved questions due or weak spots, Skim for first passes that cannot fit; a first-pass budget line, "○ First pass: N questions left across L lectures · about K a day for D days" (`firstPassBudget` in `weekCalendar.js`: one question per unanswered objective part, a floor for lectures whose part map is not built yet); the day's queue is frozen with its cap, so a reload never pulls in a new topic unless the daily limit is raised (`frozenDayQueue`); signed in, the frozen queue is shared across devices in `users/{uid}/kv/rxt-today-queue-v1` (`stores/todayQueue.js`, `todayQueueSync.js`: the cloud copy wins, and nothing is frozen until it has loaded), with a localStorage copy for signed-out use; work ahead; day schedule) · Exam sprint (mixed timed exam link, school review, top-two sprint) · Progress (projected score `ProjectedScoreCard.jsx` / `projectedScore.js`: school-emphasis-weighted smoothed objective accuracy vs 80% with the five biggest gains; daily score, block practice, readiness) |
| Lectures | `features/tracker` + `features/lectures` | list view: one stats line + search, tabs Focus (urgency-ranked released lectures) · Library (status/type/week/sort dropdowns; sorted by number unless another sort is picked, lectures before DLAs; week groups, bulk select); compact rows with progress, accuracy, weak/ready counts, question reviews ("2/4 reviews": days with ≥5 independent answers on the lecture, or one per objective for smaller lectures; target 4 spaced reviews, `lectureReviewDays.js`, also shown under the lecture title) and next review, Study/Quiz and a ⋯ menu (log study, date, number & details, confirm for this term, not taught this term, rename, delete); an Unconfirmed status filter, bulk Confirm / Not taught, and a collapsed "Not taught this term" list with Restore (`lectureStatus.js`). Lecture workspace: pre-read, study flow; tabs Companion · Practice · Learn · Progress · Sources & tools (`LectureWorkspaceNav.jsx`; the last of Companion/Practice used reopens, quiz launches from Today land on Practice). **Companion** (`LectureCompanion.jsx`, `engine/lectureCompanion.js`, store `kv/rxt-lecture-companion-v1:{lectureId}`): optional AI units: only on request ("✨ Suggest units with AI" in the Units sheet; the card makes no AI call when it opens) the lecture is split into conceptual units (contiguous slide ranges grouped by concept, each linked to the objectives it teaches; groups of 5 slides when the AI is unavailable, which stepping ignores), editable (rename, merge, split, set slide range, link objectives). There is no in-app slide reader: Louis studies from his own PDF, so the Companion only chooses slides (an "open in PDF" link at the section's first slide appears when the PDF link is already known) and the slide text is used only as quiz evidence and for local filler detection. Study by slide range (`engine/slideRange.js`): the AI units are optional. Near the top of the card a section control shows "Slides [a]–[b]" (editable; Go applies a typed range) with ‹ › to step to the previous or next section and "Done ✓". Stepping uses the suggested units when there are any (units grouped 5 slides at a time because the AI was down don't count), otherwise same-length ranges; filler slides are skipped and every shown range is trimmed to its teaching slides. With nothing picked the card selects the next unstudied teaching slides (the first open unit, or a 6-slide range from the first uncovered teaching slide). A picked range is a unit with id `range:<start>-<end>` (kept in the companion record's `ranges` with `lastRange`). Done ✓ marks the section covered, starts the 15 min recall timer and selects the next section. Typed ranges are clamped to the lecture's real slides; empty, unreadable or backwards input is rejected with a message. **Section recall is questions**: "Test independent recall" (and a due 15 min check from the header chip, the due banner, a notification or Today) starts a closed-book set of 4 questions on the current section through `runQuiz`; when the set is submitted `LectureStudyFlow` passes the score to `recordRecallQuiz` (`companionRecall.js`), which scores a due check (≥ 70% passes and moves the schedule) or otherwise counts it as practice and starts the schedule. "Generate clinical quiz" makes 5 vignettes on the current section. Neither is ever disabled for a missing unit or objective link: unlinked sections use the lecture's objectives scoped to those slides. "Study next section" only selects the next section (or the current one if not yet done). Filler slides are skipped automatically by text heuristics (title slide incl. "## Part n · file.pdf" import markers and a title on slide 2–3, copyright/recording/warning/disclaimer and "safe and supportive" content notes, objective-list slides incl. repeated objective dividers via `isObjectiveIndexText` and "Aim of the Session", recommended reading/references, "Questions?"/thank-you/"Connect with me", blank): left out of reading, rebuild checks (`unitText`), quiz slide scope (`_pageRanges` split around skipped slides), recall-index slide counts and coverage. The header shows "Skipped N slides (title, warnings, …) · show"; each flagged slide can be put back or skipped again, saved per lecture (`unskipped`). Slide numbers shown, including PDF links, stay the lecture's real numbers. Layout: one centred card (max 640px): a dark header with the active lecture, current unit and a quiet recall chip ("⏰ Recall in m:ss", "⏰ Recall due · unit" button, or "✓ Recalled at 15 min"), two tiles (slide position, unit status) and six action rows (Study next section, Test independent recall, Generate clinical quiz, Audit objective coverage, Retest weaknesses, Generate targeted Anki cards), plus small links for Units, Export to Obsidian and Recall settings and the study time (time from selecting a section to pressing Done, `selectedAt` → `studyMs`, capped at 2 h). Every heavier surface opens in a focused modal sheet (`CompanionSheet.jsx`: Escape, ✕ or backdrop closes, Tab stays inside, focus returns to the row) that closes back to the card: the units list (coverage, mastery, related lectures, recall per unit; Quiz current section with 3–5 size; Edit units), the audit sheet (coverage = share of slides in units marked covered, mastery = objectives shown ready on questions from `objectivePracticePlan`, Lecture mastery exam, related weak spots checkbox, Mastery dashboard with trends), Anki cards, Obsidian export and recall spacing/notifications. Per section: pick slides → Done ✓ (covered, 15 min recall timer starts, next section selected) → questions. The earlier read → rebuild-from-memory → AI check loop was removed; reconstructions saved before remain in the record and the dashboard's Reconstructed column. Coverage (○ Unstudied · ◐ In progress · ✓ Covered) and mastery are tracked separately. Actions: Study next section, Test independent recall, Quiz current section (3–5 questions through the normal `runQuiz` pipeline, objectives limited to the unit's slides via `_pageRange`, which `withPartTargets` honors), Generate clinical quiz (5–10 questions over the studied units' slides; the current unit's micro quiz when nothing is studied yet), Audit objective coverage → Mastery dashboard (`LectureMasteryDashboard.jsx`, `engine/lectureMastery.js`: a row per unit with coverage, mastery, retention and a next-action button; recurring wrong associations; an objective × Studied / Reconstructed (rebuild ≥ 70%) / Tested / Applied (correct second- or third-order question) / Retained (passed every scheduled recall check) matrix), Retest weaknesses (fresh questions on objectives with open gaps through `runQuiz`, scoped to their units' slides, recurring wrong associations first, then struggling, then developing; opens Practice → Weak spots when nothing is open), Lecture mastery exam (15–25 questions over every unit-linked objective, earlier misses and misconceptions first, fresh scenarios only). Targeted Anki cards (`CompanionAnkiCards.jsx`, `engine/companionAnki.js`): cards only from identified weak spots (points wrong or missing in a unit rebuild, incomplete mechanisms, independent question misses, recurring wrong associations), written by AI from the unit's slides in the approved Proper Learning atomic style (note type AnKingOverhaul, one fact per blank, Text / Extra / Lecture Notes), tagged `PL_Atomic PL_Companion PL_Lec::… PL_Obj::<last 4> PL_Unit::<unit> PL_Err::<K|T|M|D> PL_Priority::<high|medium>`; a preview lists every card with a checkbox, near-duplicates of notes already in Anki (found with the objective tag search plus the target deck, read through AnkiConnect) or added earlier are unchecked; Add (AnkiConnect `createDeck` + `addNotes`, `allowDuplicate:false`) goes into the lecture's Proper Learning deck under `::Companion`, only after the preview; when AnkiConnect isn't reachable from the page the cards download as an Anki import file (`#notetype`/`#deck`/`#tags` header). Added card texts are kept in the companion record (`anki.added`) so they aren't offered again. Export to Obsidian (`CompanionExport.jsx`, `engine/companionExport.js`): a `(C) <Module> Lec n — Companion.md` note beside the lecture's Objective Map (`Knowledge Bank/(C) Objective Maps/<Term>/<Module>/`, term and module folders editable and remembered per block) with YAML frontmatter (lecture, module, term, units covered, objectives ready, open gaps, misconceptions, study minutes, related Objective Map) and sections Progress, Units, Verified unit summaries (rebuilds scoring 70%+), Knowledge gaps, Misconceptions, Reasoning errors (miss-reason labels replayed from `reflectionJournal` for this lecture's questions, `lectureReflections`), Objective coverage (the dashboard matrix) and Review tasks; plus one TaskNotes task per open gap in `System/TaskNotes/Tasks/` (status/priority/scheduled/contexts/projects frontmatter, linked to the lecture note and unit). Delivered as a zip mirroring the vault folders, the note alone, or written directly through the Obsidian Local REST API (URL + key kept in this browser only); the first direct write lists every file and asks for approval, and task files that already exist are never overwritten. Links between lectures (`engine/companionLinks.js`): a unit is related to another lecture in the block when its title and objectives share 2+ distinctive terms with that lecture's objectives (terms used in at most a third of the block's lectures); unit rows show "↔ related in Lecture n · Title (terms)", and when related objectives are weak a checkbox adds them as an integration focus to Retest weaknesses and the Lecture mastery exam. Learning trends (`LearningTrends.jsx`, `engine/companionAnalytics.js`, in the Mastery dashboard, scope This lecture / Whole block): by day while the data spans three weeks or less, else by week (last 8 periods), independent vs assisted accuracy (evidence journal), recall pass rate (unit recall history; block-wide from the recall index, whose entries now also carry check history, slide count and `coveredAt`), cumulative coverage (% of slides for a lecture, units for a block) and the error-code mix (miss reasons), each as a text bar plus percentage and counts with a ↑/↓/→ summary in words. Misconception tracking: the same wrong choice text picked on 2+ different questions for the lecture's objectives (independent answers, `learningJournal` contrasts) is a recurring wrong association, resolved once each objective it touched has a later correct answer. Too Hard: next to Help Me Reason in untimed practice, "Too hard? Walk me through it" runs the six-step guided walkthrough (what is asked → significant findings → concepts involved → mechanism → eliminate alternatives → most likely answer) with a hint per step that grows stronger by step but never names an option, saved with the coach state (`step`) and recorded as assisted (`ui/HelpMeReason.jsx`, `WALKTHROUGH_STEPS` in `engine/reasoningCoach.js`), Anki search for the unit's objectives. **Explain it in your own words** (`ExplainSheet.jsx`, `engine/explain.js`, `engine/explainSchedule.js`; stores `kv/rxt-explain-packs-v1:{lectureId}` and `kv/rxt-explain-v1:{lectureId}`): after Done ✓, each concept that finishes on those slides and has prompts asks three short answers (what it says, why it happens, one prompt per 2–4 big ideas plus how they fit together), at most three concepts per Done; "I don't know" and "Skip for now" always work, drafts are saved on the device as they are typed, and model answers show together after the third answer. A lecture without prompts behaves as before. Prompts are written ahead of time by the cloud question bank (`src/server/explainPacks.js`): every idea must quote its slide (checked in code) and a second call reviews each concept; the `EXPLAIN_PROMPTS` setting (functions, default `off`) turns this on for normal bank runs, and `enqueueQuestionBank({ explainOnly, force, singleRun })` writes them for one lecture. The answer is saved, then the `gradeExplanation` function (`functions/explainGrade.js`, shares the daily spending cap) marks each big idea got it 1 · partly ½ · left out 0 · mixed up 0 from all answers together; the score is computed in code, small facts never score, and a mix-up shows only when the learner really wrote it. Nothing waits for it: unfinished grades are asked for again (`reserve/explainGrading.js`), and after three failures the learner marks it themselves. Each graded concept gets an FSRS schedule (`ts-fsrs`, 90% retention): under 70 is a miss, 70–84 Hard, 85+ Good, e.g. days 3 and 17 when strong; after two passed checks with the next gap at 45+ days it is learned and leaves, returning only when a question on it is missed later. A check that would land after the exam moves to the week before. Today shows at most five a day (likeliest forgotten first; the rest wait uncounted). Under 70 also makes the concept weak on the concept bar (solid drops to shaky) and adds it to Retest weaknesses; 70+ moves an untested concept to shaky, and solid is still earned on questions. **Spaced recall timer**: rebuilding a unit or marking it covered schedules closed-book recall checks at 15 min (the default; longer checks such as 1 d or 1 w can be added in the header's interval editor, saved to `kv/rxt-recall-settings-v1`); a check is the rebuild → verify loop with slides hidden, recorded as an independent attempt; ≥ 70% advances to the next interval, below steps back one, passing the last check ends the unit on "✓ Recalled at 15 min" (retention shown per unit, separate from coverage and mastery). Countdown in the Companion header chip and on each unit row (Units sheet); when due: ⏰ alert there, a shell-wide strip on every page (`RecallDueBanner.jsx`), a browser notification once per check when allowed (`useRecallDue.js`), and Recall rows on Today's plan. Schedule lives in the lecture's companion record plus a cross-lecture index `kv/rxt-recall-schedule-v1` (`stores/recallSchedule.js`); opening a due check jumps to that lecture's Companion on the unit's recall. Practice tab is one card with a mastery-ladder status line and modes Quiz · Weak spots · Missed · Checkpoint (`PracticeModeTabs.jsx`); Weak spots has "⧉ Copy Anki search" (`features/anki/AnkiSearchButton.jsx`, `engine/ankiSearch.js`) for the cards of struggling objectives, or the whole lecture when none are struggling — Anki notes carry `PL_Obj::<last 4 digits>` + `PL_Lec::<module>::<lecture>` tags from the Proper Learning refactor, the 4 digits repeat across courses so each objective is searched as that pair, read from `users/{uid}/kv/rxt-anki-objective-tags-v1` (written by the refactor pipeline; superseded notes excluded, suspended cards included so they can be unsuspended), full ladder on the Progress tab; Learn tab is one card with modes Connections · Repairs (the Guide tab, guided tutor, mental-model, study-guide and lecture-facts views were removed, and lecture import no longer generates study guides or mental models; atoms are still extracted because quizzes use them); objective coverage/connections (incl. ✓/⚠ check that every slide objective code is uploaded, `objectiveCompleteness.js`), figures, question bank upload; a **School questions** line under the title ("N homework · N IMCQ · N ESoft" linked to this lecture from every bank in any block, `lectureSchoolQuestions.js`) with **Practice these N**, which starts an untimed practice set and opens it in the Exam tab; list rows show the same summary (✎) |
| Objectives | `features/objectives` | objective tracker per block: one stats line and one tab bar with counts (By lecture · Needs repair · No answer evidence · Developing · Mastered · Coverage · Reference sources); By lecture is a single searchable list sorted by priority (or next review, lecture order, objective count) with each lecture's exam-aware next review date and a Due-for-review filter; PDF objective import, re-extract all and the answer-history audit live under ⋯ Tools; quiz launch |
| Exam | `features/exam` | one stats line + a **+ New practice set** button + tabs **Practice** (a compact ◐ resume list; **Start a practice set** tiles Homework / IMCQ / ESoft / Mixed timed exam / Full NB exam — the format tiles open the launch modal preset to that format, Mixed opens a side sheet (`mixedExam.js`: keyed school questions from every lecture in the block, round-robin by lecture, shuffled, 20–80 at 72 s; Today's "Set up mixed exam" opens that sheet once); **Practice a topic**; prepared sets as one-line rows with Start / Prepare missing, Edit (side sheet) and Delete (inline confirm)) · **Question banks** (category chips with counts, one row per bank with Resume / Practice / Practice missed / Timed; clicking a bank drills into its own view with curriculum links, attempts with Review, rename/assign date (a rename is the bank's `displayName` in `rxt-question-bank-meta`; `logic/bankDisplayName.js` + `BankNameProvider` in `Shell.jsx` resolve it by filename or alias, so the new name shows in every block's Exam tab, the CBSE ESoft list and BSCE map, quiz headers and the Today alignment panel, including past sessions), **Move to block** (`withBankMoved` in `bankExamBlocks.js`: files the bank under the chosen block in `rxt-question-bank-meta` and drops the "also this block's exam material" mark that listed it in the block it left, so it leaves that list from any block; questions and links stay, attempts stay with the old block; a bank listed only as exam material shows "Filed under …") and question analysis; **Manage banks & reports** opens a sheet with relink, assessment setup and score-report upload) · Missed questions · Weak concepts · High yield · Results (80% goal validation, dashboards, school-style alignment and school subject weighting as plain sections, no fold-outs). Side sheets are `ui/Sheet.jsx` (Escape, ✕ or backdrop closes); drill-in headers are `DrillHeader` ("‹ Back"). **Practice a topic** (`TopicPractice.jsx` / `topicFocus.js`: type e.g. "PICA vs AICA, medial medulla"; matches objectives, key facts and on-demand lecture text in the block, case-sensitive abbreviations, then launches a focused repair set that follows the mastery ladder); high-yield ranking `HighYieldPanel` / `blockHighYield.js` |
| More | `Shell.jsx` `MoreTab` | one card with tabs Anki struggles (Struggle Tracker) · Admin (question diagnostics, allow-listed users only). Weak concepts live on the Exam tab and per lecture; the adaptive session, the calibration session and BlockHome were removed (saved calibration history is still read by readiness views) |


**No waiting on AI while studying** (rule since 2026-12-16): AI work happens ahead of time in the background; at
study time only prepared questions are used.

**Do this next** (top of Today, `features/today/DoThisNext.jsx`, `engine/doThisNext.js`): one button that starts the
single best next task, labelled with what it will do ("Next: Review · DLA 2 Porphyrias (10 q)"). It picks the first
unfinished item in today's frozen queue whose lecture already has enough ready questions (at least 5, or the whole
planned quiz if smaller; items still being prepared are skipped and counted, never waited for), else a recall check
that is due, else a quiz on the 5 weakest concepts of the lecture with the most ✕ weak concepts that has ready
questions. "Ready" = reviewed unseen reserve questions plus reviewed saved questions due for spaced review
(`instantQuestionCount`). Under the button: "⚡ N of M upcoming lectures ready" (a full 10-question quiz ready) and
which lecture the background builder is preparing.

**Concept map** (Concept bar → **Concept map**, `features/lectures/ConceptMap.jsx`, `engine/conceptMap.js`): a
one-screen SVG of the lecture's objectives on a ring, each node numbered and coloured by its concept-bar status
(✓ solid / ◐ shaky / ✕ weak / ○ not tested yet, with the symbol and word in the list beside it). Lines join
objectives whose stored, reviewed connections (objective connection map) cite the same lecture slide, at most 3
per objective. Tap a node for the objective, its connections (state, "builds on" prerequisites, slide) and
**Quiz this concept**. No AI at view time. A lecture with no stored map shows its concepts grouped by Lecture
Companion unit (else objective code prefix) and queues the map build in the background
(`shell/reserve/connectionMapQueue.js`: two objectives per batch, one lecture at a time, off Gemini and Claude,
keeps running after the panel closes).

**Concept bar** (lecture header, `features/lectures/ConceptBar.jsx`, `engine/conceptBar.js`): "Main concepts: 7 of 10 solid"
with a segmented bar and, when opened, every concept still to work on (✕ weak first, then ○ not tested yet with
the most school-tested first, then ◐ shaky) and **Quiz the 5 weakest**. Each lecture objective is one main concept:
✓ solid = ready in the objective practice plan, or Application or higher on the mastery ladder with no repair due;
✕ weak = struggling (latest miss, or under 60%) or a ladder repair due; ◐ shaky = answered but neither; ○ = no
independent answer. Instant, from stored evidence only (no AI call). The Lectures list rows keep their existing
✓ ready / weak counts.

**Predicted vs real score** (Exam → Results, `features/exam/PredictedVsActual.jsx`, `engine/predictedVsActual.js`):
Today's projected score card saves one snapshot per block per study day (`kv/rxt-score-projections-v1`,
`stores/scoreProjections.js`, `{ [blockId]: { [YYYY-MM-DD]: { percent, coverage, answered, objectives, at } } }`,
newest 120 days per block kept). Every school exam/quiz result of the block (`rxt-school-results`: uploaded score
reports and manually saved results) is shown next to the latest snapshot dated before the exam (up to 14 days
earlier), with the gap in points (▲ beat the prediction / ▼ below it); a result with no earlier snapshot uses one
from the exam day or up to 3 days after, labelled "after the exam". A summary line gives the mean absolute gap
and whether the app tends to under- or over-predict (pre-exam snapshots only). Results from before snapshots
started (2026-12-16) show "no projection saved".

Weak-concept objective links (`engine/weakConceptObjectiveLinks.js`): a weak concept saved with a lecture but no objective gets one when the Weak concepts view loads — an exact match to an objective's wording, a unique prefix of it, or word overlap of at least 0.55 (Dice) that beats the runner-up by 0.08; anything less links nothing. Exam-report categories are skipped, concepts that already have objectives are never changed, and each attempt is stamped in `objectiveLink` so it runs once per concept. On 2026-11-27 data this linked 409 of 750 unlinked concepts (309 exact, 74 prefix, 26 overlap).

IMCQ / school key decks (question slide followed by the same slide with the answer marked): `examParser.groupPairedKeySlides` pairs them by number, by repeated slide text (unnumbered D&M decks) or behind a running header (MSK), strips objective text from choices, and numbers unnumbered items by position. The marked answer is read by the AI image reader (one retry); if any answer cannot be read, `assertPairedKeysRead` stops the import and names the questions instead of saving them unkeyed.

IMCQ deck + answer-explanation handout: uploading `NB+IMCQ+KEY_0N` (or `NB IMCQ N Practice Questions`) together with `NB IMCQ N Answer Explanations` makes one bank (`pairImcqExplanationFiles`, `mergeImcqKeyWithExplanations`): the deck keeps its original vignette, figures and choices; the handout supplies the written key (no AI image read for those items) and per-choice ✓/✗ notes as `whyWrong`; a deck slide the parser misses is filled from the handout; mismatched choice sets stop the import. Figure credits and scattered figure labels are stripped from choices.

Importing: the ⋯ menu's **Add lectures** (`BulkImportModal.jsx`) takes files or a folder, one lecture per file, filling scheduled rows; its "Combine them" link opens `AddLectureModal.jsx` for several files that make one lecture (also used by re-extract). **Lectures from an earlier term** (`lectureProvenance.js`): "Where are these from?" is pre-picked from the dates in the file names (newest date over 60 days old = earlier term; with only a "(2026)" tag from the Downloads automation, a past year = earlier term and the current year must be picked by hand) and stamps every lecture with a source and a status. Earlier-term lectures are *unconfirmed*: fully studyable, badged on the list, given no teaching date from the old file name, and their question banks build slowly in the cloud (`nextUnconfirmedLecture`: one at a time in course order, at most 5 new lectures a day, none while another bank is building or once the daily cap is hit) unless confirmed, planned by Today or dated within 7 days, which puts them in the normal queue. When this term's own deck arrives with the same title, it fills the same row even under a new number, so notes, answers and quiz history stay; a re-read objective keeps its id (`replaceLectureObjectives`). An earlier-term file never overwrites this term's content. **Question banks** (`QuestionBankModal.jsx`) is one type picker (ExamSoft/exam · IMCQ · Homework · Clickers), one files/folder chooser (image-only selections import as clickers; stray images in document folders are skipped), Options (wrong-only, AI cleanup, hold out for testing) and the uploaded-bank list with confirm-before-delete.

**Background question reserve** (`shell/reserve/questionReserve.js`, `useQuestionReserveBuilder.js`, mounted once in `Shell.jsx` for the active block): while the app is open and visible, and no quiz is being prepared, RxTrack adds one reviewed batch of 5 at a time (every 45 s at most) to the lecture question pool (`rxt-gen-questions`, the same store lecture quizzes draw from). Lectures, in order (`reserveLectures`, at most 24): Today's plan order first (today's frozen queue, then the rest of the week's planned first passes and reviews, published by Today through `shell/reserve/reservePriority.js`, `localStorage rxt-reserve-priority:<blockId>`), then anything uploaded in the last 3 days, then lectures dated within 7 days of today (nearest first), then later upcoming lectures (soonest first); unconfirmed earlier-term lectures count only through the plan or the 7-day window, and removed ones never. Every lecture first reaches one full quiz (10 ready), then 20, before any grows toward 40 (ready = reviewed, unseen, non-fallback v2 questions). It runs the normal objective-first pipeline (adaptive objective order, school exemplars, independent review) at the lecture's default difficulty, and uses only Ollama Cloud and Codex: `questionPreparationDeps(…, { excludeBackends: ["gemini-api", "claude"] })` keeps it off pay-per-call Gemini and off the Claude CLI, whose subscription limit is kept for quizzes the learner starts. A lecture whose batch fails or saves nothing pauses 30 min; an exhausted route pauses the builder 15 min. Lecture quizzes now take reserve questions up to one difficulty level from the requested one (exact level first), so background-built questions are used instead of waited for. If nothing targeted is ready, a lecture quiz opens at once with any reviewed saved question for the lecture (unseen at any difficulty, then saved questions due for spaced review, latest misses first; retests stay on their target objectives; `instantFallbackQuestions`) and new questions are appended as they pass review. The lecture Practice card shows "⚡ N questions ready to go". **The pool never evicts** (since 2026-12-17): every lecture and every saved question is kept, stored as per-lecture Firestore shards under 350 KB each (`rxt-gen-questions-v2:<lectureId>:<part>`, indexed by `rxt-gen-questions-index-v2`). Before that, only the newest 150 questions per lecture and the 30 most recently updated lectures were kept; lectures evicted that way were only marked `deleted` in the index, and `read()` now restores them from their surviving shards and re-indexes them on the next save.

**Cloud question bank** (deployed to `rxtrack-med` 2026-12-17; key in the `OLLAMA_API_KEY` Firebase secret; params `QUESTION_BANK_DAILY_USD` and `QUESTION_BANK_WRITER` in `functions/.env`; always deploy with `--project rxtrack-med`, because the Firebase CLI's active project for `~/projects` is gym-flex). Each lecture's full reviewed bank is built in Firebase, not in the browser and not through the Mac bridge. The app (`shell/reserve/cloudQuestionBank.js`, `useCloudQuestionBank` mounted in `Shell.jsx`) sends recently uploaded and upcoming lectures, two per 2 minutes, to the `enqueueQuestionBank` callable: lecture text, atoms and the lecture's selected objectives (with parts and practice evidence). The callable stores that snapshot in Storage (`question-bank-jobs/<uid>/<lectureId>.json`) and sets `users/<uid>/questionBankJobs/<lectureId>` to `queued` (client read-only in `firestore.rules`). `processQuestionBankJob` (Firestore trigger, 540 s, 2 GiB) runs the app's own engine: `src/server/cloudQuestionBank.js` is bundled with esbuild into `functions/lib/questionEngine.cjs` (`scripts/build-functions-engine.mjs`, the functions predeploy step; the firebase web SDK is stubbed and stores read a preloaded copy of the user's `kv`/`state` documents through the cloudBase backend seam), so drafting, blind solve, review, repair, school examples and learner evidence are exactly the app's. Questions are saved into the normal question shards, tagged `preparedBy: "cloud-bank"`. The app and a run write the same shards, so both save one lecture at a time in a transaction that merges into what Firestore holds then (`saveLecture` in `stores/generatedQuestions.js`; `transact` in `functions/questionBank.js`): neither can drop the other's questions or another lecture's index entry. Target: 3 per objective, 20–80 per lecture (`bankTarget`). Difficulty is mixed (`nextBankDifficulty`): rounds alternate medium and hard; an expert-level lecture adds expert rounds only after medium and hard have both produced questions, and a level whose round saved nothing sits out one round (three empty rounds in a row end the run). Review rules are the same at every level. Cloud banks also allow **board facts** (`src/engine/boardFacts.js`, `cfg.allowBoardFacts`): standard, uncontested Step 1 / First Aid-level facts not on the slides may support a question (vignette detail, an intermediate step, a distractor explanation), and may be the tested relationship itself only when the lecture names its topic (a slide listing PCT allows "UROD deficiency causes PCT"); topics the lecture never mentions stay rejected. **Concept coverage** (`src/engine/lectureConcepts.js`, store `rxt-lecture-concepts-v1:<lectureId>`): the bank job asks once per lecture for its concepts — teaching units that may span two or three slides, seeded from Lecture Companion units when present — and caches them by lecture-text fingerprint. While any concept is uncovered, a round targets only those concepts (as concept-shaped targets, without the objective-parts first-pass gate, which otherwise rejected concept-focused drafts as "missed open part") and files each question under the concept's linked objectives. It aims for at least 2 reviewed questions per concept, including concepts no objective names (written against a concept-shaped target), and tags each question with `conceptId`. Its review names the concept, not an objective, and `hasReusableQuestionReview` accepts that match; without it these questions are saved but never count as ready. The lecture screen shows "Concepts covered: N/M" with the uncovered list, and the concept bar/map rate each concept from its tagged questions (falling back to linked objectives); lectures without a concept list keep the per-objective bar. Test runs can pass `singleRun: true` to `enqueueQuestionBank` so the job does one pass and never re-queues itself; the nightly top-up clears it. Writer and reviewer list each one in `question.boardFacts`, and the explanation shows them under a "Board fact · not from your slides" label. Key, blind-solve, ambiguity and vignette checks are unchanged. In-app generation does not set the flag. A live run on Heme Synthesis and Porphyrias at expert only (2026-12-17) passed 0 of about 20 drafts, which is why. Providers (`src/server/providerChain.js`): Ollama Cloud `deepseek-v4-pro` writes and reviews (writer configurable with `QUESTION_BANK_WRITER`; `gemma4:31b` passed 0 of 12 reviews in a live run), Anthropic is the backup; a provider answering 429/402/usage-limit is paused (Retry-After honoured, else 10 min). A run re-queues itself while the bank is short and still gaining questions (at most 10 runs per lecture per day); `dailyQuestionBankTopUp` (05:00 America/New_York) re-queues short, failed, capped or stuck jobs. Spending is estimated per call and summed in `questionBankSpend/<day>`; no run starts once the day reaches `QUESTION_BANK_DAILY_USD` (default $10). The lecture Practice card and each lecture-list row (`BankCount.jsx`) show "⚡ Bank: N/M ready" with the job's state. The in-app reserve builder skips lectures the cloud job is building.

**Still waits on AI** (audited 2026-12-16): a lecture quiz for a lecture with no reviewed saved question at all (first ever quiz before the reserve reaches it: the first generated batch); starting a quiz while a foreground preparation run for that lecture is still going (asks to retry); atom-round quizzes (`quizFromAtoms`); lecture checkpoints; a pre-read not yet prefetched; the on-demand extras after an answer (tutor explanation, Help Me Reason / Review this miss, Explain the other choices), Lecture Companion unit segmentation and Anki card drafting. Grading is local and each question's explanation is written with the question, so answering never waits.

Missed questions can be marked learned (`MissedQuestions.jsx` → `rxt-dismissed-misses-v1`, `stores/dismissedMisses.js`): they leave the redo queue, accuracy history is unchanged, and a newer miss brings the question back. Redo is auto-sized: "▸ Redo missed · N" takes at most 10 a sitting, concepts with the most misses first, round-robin across concepts (`missedSitting` in `engine/missedQuestions.js`); "Redo all missed" stays as a small link when more are waiting. On a lecture's Weak spots tab each concept's quiz asks only the fresh correct answers in a row it is still short of clearing (4 minus its current run, `weakConceptQuizCount`), and with two or more linked concepts "▸ All weak spots · N" sums those shortfalls (at most 10).

CBSE question banks: the ⋯ menu's Question banks item and the CBSE Prep page's "Upload CBSE question banks" link open the bank uploader filed under the `cbse-prep` block, defaulting to the supplemental source kind. `buildCbsePool` pools them with every block's school banks, while high-yield school emphasis ignores them. The CBSE page is: a header line (exam window, days left, answered and accuracy) with a **Sources & dates** button (side sheet: bank counts and the upload link, exam window, import from a block, score-report upload); a one-row practice card with **Today's set**, the BSCE daily set (timed, all terms; `engine/bsceDaily.js` sizes it by phase: 20 a day while another block's exam is still ahead, none on that exam's day, 60 a day between it and the BSCE; `selectCbseQuestions` mode `repair-first` asks misses from earlier days first (oldest first, re-asked until right), then weak and unseen, never re-asking a question already answered that study day; "N/20 answered today"), resume buttons and **Custom…** (side sheet: count, focus, source, term, Practice quiz / Timed practice exam). Today's plan shows the daily set as a **BSCE set** row (`BsceRow` in `TodayPlan.jsx`, `useBsceToday.js`, dates from `bsceScheduleInputs`: saved exam dates, then block dates) whose button opens CBSE Prep and starts or resumes the set. Below it one tab bar (remembered in `rxt-cbse-tab`): **Systems** (default: the BSCE blueprint map; a question no keyword files can carry a saved `bsceSystem` label, AI-assigned, which `systemForQuestion` and the map's filing honor) · **ESoft quizzes n/N** (`EsoftChecklist.jsx`, `esoftChecklist` in `cbsePrep.js`: every ESoft file in the pool grouped by term in quiz order, ✓ all answered · ◐ in progress · ○ not started, answered/total and % right from any session, shown as cards grouped by term (a fully done term folds) and then by block, each with a progress bar; Start/Continue/Retake runs the quiz untimed in source order, "Redo N missed" runs only its misses; only an unfiled quiz shows a **Filed under** dropdown of blocks grouped by term, which sets the quiz's home block in `rxt-question-bank-meta` via `withHomeBlock` in `logic/bankExamBlocks.js`, which also sets its term, and an unfiled quiz shows ⚠ Not filed plus a "File under X?" button when `guessHomeBlock` finds exactly one block matching the words before "ESoft"/"IMCQ"/"Quiz" in its name) · **Report targets** (one compact row per category, top 5 with "Show all", lecture links inline, a **Practice N** button) · **History** (attempts with Review beside school grades). The older concept/objective bar charts, "Review next" and "Previously identified weaknesses" panels were removed on 2026-12-02 as duplicates of the map and report targets; the folded History and Sources sections and the always-visible ESoft list were replaced by the tabs and sheets on 2026-12-04. After a block's exam day passes, the shell no longer restores that block on load and opens the next upcoming exam (NB 3 → CBSE Prep); a block picked during the session stays. CBSE practice filters by source (`cbseSourceGroup`: All banks, ESoft + IMCQ, ESoft quizzes, IMCQs, Weekly practice / homework, NBME / USMLE samples — ESoft is recognized by filename even when filed as "school") and by term, with per-option counts.

**Score reports:** ExamSoft "Strengths and Improvement Opportunities" PDFs (ESoft quiz
or NB main exam) are uploaded from CBSE Prep or Exam → Results (`ScoreReportUpload.jsx`,
`scoreReportImport.js`). The overall score goes to `rxt-school-results`; categories
below the class average — or, for NB reports that have no average, below the 80%
goal on ≥3 questions — become exam-report weak concepts that weight exam allocation
and CBSE "weak" practice. Entry ids include the report name, so an ESoft quiz and the NB
main exam in one block keep separate rows; entries carry `reportName`/`reportDate`.
After import, `mapReportTargets.js` maps each weak category with one AI call per block
(`reportTargets.js`): broad competency/discipline/system labels (Patient Care: Diagnosis,
Neuroscience) are marked `broad`; topic categories get search keywords and the block
lectures that teach them, plus any block lecture naming a keyword in its title or using
3+ keywords in its text, and the objectives in those lectures that mention a keyword. The
result is saved as `reportTarget` and mirrored to `linkedLecIds`/`objectiveIds` for the
older readers. CBSE Prep → **Report targets** (`ReportTargets.jsx`) ranks topic categories
by gap × √questions and shows each one's lectures, objectives, matching school questions
by format (homework · IMCQ · ESoft: linked to the category's lectures/objectives or naming
2+ keywords in the stem), generated questions still unused on its lectures (ready rows of
`users/{uid}/questionPool` via `reportTargetPool.js`, plus unseen lecture-study questions
from the generated-question store via `reportTargetTopUp.js`), practice since the
report, and **Practice this category**: up to 20 questions, about 40% generated when both
kinds exist (either kind fills in when the other runs short), interleaved, missed and
unseen first. A set with generated questions is saved through the question pool's
`commit`, which marks them used in the same transaction; store questions are marked
presented. When a category has fewer than 8 unused generated questions, `topUpCategoryQuestions`
generates the shortfall in the background (top 3 open categories on page load, and the
practiced category after each launch) with the objective-first lecture pipeline, aimed at
the category's objectives on its first two lectures, and saves them to the store. A category is ✓ improved after 10+ answers on its
material at ≥ 80% over 2+ days since the report; improved categories stop steering "weak"
CBSE sets. Reports imported before mapping get a "Map report categories" button.

**BSCE blueprint map** (CBSE Prep, `BsceMap.jsx`, `bsceMap.js`): the 180 topics of the
"BSCE Review: 180 High Yield Topics" BlueSlides deck live in `bsceBlueprint.js`, each filed under
one of 12 systems and a discipline (Anatomy, Physiology, Biochemistry, Molecular Biology, …) with match keywords.
Biochemistry & Nutrition (`bio`) is its own system, split from General Principles (`gen`, now genetics,
cell biology and general pharmacology) on 2026-12-07; `BSCE_SUBTOPICS` grew to 90 board-review
subtopics the same day (enzyme kinetics, DNA replication & repair, lung mechanics, PV loops, limb
development, …).
**AI blueprint labels** (`stores/bsceLabels.js`, kv `rxt-bsce-labels-v1`, `{ labels: { [cbseQuestionKey]:
{ s, d, sub, n, at } } }`): a labeled question is filed by its label (system, discipline, subtopic and
optional 180-topic number) instead of by keywords (`bsceLabelFor` in `bsceMap.js`); unlabeled questions
still use the keyword rules below. Labels are written by a one-off batch script through the llm-bridge
Claude backend, not by the app.
A school question (homework, IMCQ, ESoft) belongs to a topic when its stem or keyed answer names one
specific multi-word keyword, one specific 9+-letter keyword, or any two keywords (`GENERIC` words such as
"hemorrhage" or "preload" never count alone). Each topic is ✕ weak (under 70% on 2+ answered, or covered by
a score-report category that is not yet improved), ✓ strong (80%+ on 3+), ~ mixed, ? not practiced, or
○ no school questions; statuses always show a symbol and word, never color alone. Systems sort by
weak topics, then mixed and untested ones, then broad report categories naming the system
("Cardiovascular System") and missed questions. The systems show as a grid of icon cards (accuracy, answered, weak topics, missed); a card is a drill-in: clicking it replaces the grid with that system's view under a "‹ All systems" header, and misses filed to no system get their own dashed card. A card's
accuracy, answered and missed counts all cover the same set: every answered school question filed to
that system (by its 180 topic, else its board subtopic, else the system its stem names, else its
explanation). A card gets the ✕-weak treatment only at under 60% on 10+ answers. Opening one has two views, **180 topics** (by discipline, weakest
first, optional "Hide strong") and **My misses** (by subtopic), with a discipline picker for both, with **Practice weak topics** for the whole system (up to 20 questions, missed first, then unseen). Opening a
topic shows each missed question with ✕ your pick and ✓ the key, plus review actions: **Practice**,
**Bootcamp ↗** (Google `site:bootcamp.com` search), **AI quick review** (`callAI`, llm-bridge first;
a 60-second consolidation that explains each wrong pick) and **Google ↗**. Below the 180-topic checklist,
**Your misses by subtopic** files every missed school question Bootcamp-style, system → discipline →
board-review subtopic (`BSCE_SUBTOPICS`, `subtopicForQuestion`; e.g. Neuro · Pathology · Demyelinating &
degenerative diseases holds both MS and Guillain-Barre), with the same review actions per subtopic and a
`BSCE #n` tag when the question also names one of the 180 topics (which then fixes its system; a
miss no board subtopic fits files under that topic's discipline and name). "Other" sorts last.
Topic matching runs off a word index of the pooled questions (each text normalized once), so
building the map takes well under a second on ~2,000 school questions. Keywords
shared by several topics ("demyelinating", "conjugated bilirubin", "seminiferous") are `GENERIC`, so they
no longer place a question on a topic alone. On 2026-12-02 data, 280 of
1,991 school questions mapped to 87 of the 180 topics.

**Recorded picks from quiz reviews:** an uploaded bank whose items carry `Currently Selected: X` (or
`Your answer: X`) keeps it as `learnerAnswer`. `cbseProgress({ pool })` counts that pick as one early
attempt (`at: 1`), so CBSE stats and the BSCE map see the miss, and any later practice of the question
replaces it. The ExamSoft text form needs `Question #: 1..N` numbered in order and a ✓ before the keyed
choice.

Other feature dir: `features/cbse` (CBSE prep dashboard). Deep Learn and Patient Recognition
were removed on 2026-11-24 (unused since July; their Firestore data was left in place). Admin screens (`QuestionDiagnosticsAdmin`, `SourceUseAdmin`,
`SourceRelationshipsAdmin`, `ObjectiveIntegrityAdmin`) are gated by
`VITE_RXTRACK_ADMIN_UIDS`.

### Data model (Firestore)

Per user, under `users/{uid}/`:

- `state/{terms,completion,performance}` — core study state documents
- `kv/{key}` — one doc per synced store key (see `src/stores/index.js`), including `rxt-school-results` and `rxt-score-projections-v1` (daily projected-score snapshots)
- `objectives/{blockId}` — block objectives
- exam sessions, generated questions, learner evidence, MCQ bank, images —
  sharded docs owned by their `src/stores/*` module
- question banks: one `kv/rxt-question-bank-v2:{filename}` doc per bank plus the index `kv/rxt-question-bank-index-v2`; a whole-library save never deletes a bank its object lacks (stale snapshots once deleted CPR 1 ESoft Quizzes 1–2), only `removeBank` marks one deleted

Lecture provenance fields (all optional; missing means this term's own, confirmed): `contentSource` (`prior-term` · `official`),
`contentSourceLabel` (e.g. "Jun 2026 term"), `confirmation` (`unconfirmed` · `confirmed` · `removed`), `confirmedAt`, and
`previousLectureNumbers` (numbers it had before the course moved it, so objectives from the old number still match).
Removed lectures are hidden by `useLectures` unless `includeRemoved`; nothing is deleted.

`rxt-lec-meta` (lecture metadata cache) still lives in localStorage, metadata only
(`stripLectureBodyForLocalCache` in `shell/logic/lectureMetaCache.js`): slide text and NotebookLM
notes stay on the Firestore lecture document, and the teaching map is cached as
`teachingMapIndex` (summary, clinical hook, section titles and relevance, which is all lecture
matching reads via `teachingMapForMatching`). Lecture pushes drop `teachingMapIndex`
(`lectureMetaForCloud`) because a merge would replace the cloud map's `sections` array. The sign-in
`kv` pull does not restore cloud-served caches (`isCloudServedKey` in `stores/capped.js`: question
bank shards, bank analyses, atom indexes, generated-question shards) and removes copies an older pull left behind.
**Opening the app**: a browser that has loaded this account before opens at once on its cached lectures and refreshes in
the background (`hasPulledBefore`); a first visit waits up to 8 s. The lecture list and `kv` names are read through the
REST API with a field list (`firestoreSelect.js`), because the web SDK would download every deck's slide text. Rules:
`firestore.rules`, `storage.rules` (owner-only folders: `lecture-images/`, `question-images/`,
`exam-sources/`, `lecture-sources/`, and the upload-only PDF inbox `users/{uid}/ocr-inbox/` the OCR
functions read and delete); indexes: `firestore.indexes.json`. Storage
bucket CORS: `storage.cors.json`.

### Cloud Functions (`functions/index.js`)

| Function | Purpose |
|----------|---------|
| `aiComplete` | server-side AI gateway (Anthropic / Gemini), uid allow-list |
| `buildRecognitionBank` | builds recognition items from Anki cards (used by Anki sync) |
| `geminiOcr` | main lecture OCR: Gemini (`GEMINI_OCR_MODEL`, default `gemini-3-flash-preview`) reads the uploaded PDF from `users/{uid}/ocr-inbox/`, transcribes slide text and figure labels, describes diagrams, returns marker-paged markdown, deletes the upload |
| `datalabConvert` | Datalab OCR proxy (deployed only when `DEPLOY_DATALAB` is set) |
| `bridgeStruggleTaskToFocusHud` | pushes struggle tasks to the focus-hud project |

Secrets (`firebase functions:secrets:set`): `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, `DATALAB_API_KEY`. Optional env: `ALLOWED_UIDS`,
`ANTHROPIC_MODEL`, `ANTHROPIC_BASE_URL`, `GEMINI_MODEL`, `DATALAB_URL`.

## Question generation

Objective ownership: on strict reviews the reviewer names the source objective a draft actually tests. If that is another objective in the same quiz, the draft is re-filed there (`refileToReviewedObjective`, `refiledFromObjectiveId`) instead of being rejected; only an owner outside the quiz is still `objective_mismatch`.

Answer reveal (lecture quizzes, practice and exam review): each choice's reasoning shows directly under that choice (`choiceNotes` / `ChoiceNote` in `ui/QuestionExplanation.jsx`) — "✓ Why this is right", "✕ Why your answer is wrong", or "Why not" — and the block below the choices keeps only the general explanation. Distractors named in a source rationale get that sentence; an "Explain the other choices" button (`ui/ExplainOtherChoices.jsx`) asks the AI for one-line "why not" notes for the rest, labelled (AI) and cached per question on the device. Lecture quizzes show "Seen before: N× ✓ ✕ …" from the evidence journal; original school questions are keyed by their stem (`engine/questionHistory.js`), and the quiz fill-in skips school questions already answered. During a lecture quiz, **← Prev** opens read-only review of earlier answers (`AtomQuizReview.jsx`: ✓ correct answer, ✕ your answer, confidence, explanation, Prev/Next, back to the current question).

**School questions are shown as-is** (`isSchoolKeyed` in `ExamSessionRunner.jsx`: a question-bank item with an answer key — ESoft, IMCQ, homework, BSCE practice). Since 2026-12-16 these hide the AI reasoning coach (Help Me Reason / Too hard?), the "Explain the other choices" button, "Review this miss", "Save a sticking point" and, on the review page, the question-details meta and "Rate or report" (still in the runner's ⋯ Tools); the "source key preserved · not independently verified" banner is gone for all banks, and an explanation marked `explanationSource: "ai"` shows "AI-written rationale · not from the school key". A practice header whose questions carry no section shows the bank name instead of "Section not identified".
**Stem layout** (`engine/stemLayout.js`, used by `ui/QuestionStem.jsx`): stems render at 15–16 px; a stem with flattened "•" bullets is laid out exam-style — vignette paragraph, lab results as a Test / Result / Reference table ("(Normal: …)" goes to the Reference column), other bullets as a list, "•FIGURE A: …" text moved out of the stem into figure captions, and the final question on its own line. Inline lab reference ranges are off by default (toggle in ⋯ Tools); a lab value still opens its range on click.
**Figures** (`SchoolQuestionFigure.jsx`): a question with no figure flag (`hasImage`, `imageQuestion`, `imageDependent`, `sourceFigureCropped`) and no figure wording in its stem shows nothing, even when a source page image exists. A saved crop shows directly as the exhibit (460 px tall at most, small images widened to 360 px), click to enlarge full screen (Escape or ✕ closes), with one small "Wrong figure?" link in the runner and none in review. Uncropped source pages keep the first-pass crop flow.
**Review page** (`SubmittedExamReview`): score line, filter tabs (Incorrect / Correct / Unused / All with counts) and the questions come first; lectures to revisit, the objective report, the Goodnotes export and checkpoint reports sit below in a collapsed "Study report" (open by default for checkpoints and reserved assessments). The four stat tiles were removed as duplicates of the score line and tab counts.

Answer-choice terminology (`QUESTION_CHOICE_CONTRACT` in `engine/questionContract.js`): the keyed answer and its comparable distractors use the term the lecture uses most often for a concept, not a once-mentioned synonym, so difficulty comes from reasoning rather than unfamiliar wording.

Core: `src/engine/mcq.js` (prompt assembly, review, repair). Routing:
`src/questionPreparation.js`. Exam sets: `src/shell/features/exam/generation.js`
+ `launchExam.js`. Lecture quizzes: `src/shell/features/objectives/quizLaunch.js`.

**Inputs, in priority order**

1. **Objectives** set scope; **lecture excerpts** establish factual truth.
2. **School questions** (uploaded banks, classified by `exemplarSourceTier`:
   `examsoft`, `imcq`, `homework`, `clicker`, `school`) set wording and
   difficulty. Keyed, trusted ones are also factual evidence. Reserved banks
   (`sourceUse`) are kept out of generation for honest timed assessments.
   **In-lecture questions** (practice, post-lecture, formative and flipped-class
   items the lecturer put on the slides) are found in the lecture's own slide
   text with no AI call (`engine/lectureSlideQuestions.js`), paired with the
   answer/debrief slides that follow, keyed by a printed key or one AI read of
   those answer slides, and saved as the bank `<lecture title> · in-lecture
   questions` (`sourceKind: "lecture"`). They count as the `homework` tier for
   style (same-lecture examples rank first) and weigh ×1 in High-Yield. They
   join lecture quizzes only when the opt-in **Mix in this lecture's own slide
   questions** checkbox under the quiz button is on (`LectureQuestionMixToggle`,
   `LectureSlideQuestions.jsx`, remembered in `localStorage` `rxt-mix-lecture-qs`):
   about a quarter of each new quiz, unanswered then previously missed first.
   The first enable keys them. Keys read from lecture text with no answer slide
   are flagged for checking.
3. **Step 1 editorial standard** (`step1WritingStandard.js`) improves clarity
   and distractors but never overrides school difficulty.

**How school style is applied**

- **Hard quizzes and Checkpoints are IMCQ-first** (`challengeTemplates`,
  `templateSourceRank` in `mcq.js`): difficulty `hard` or
  `templatePriority: "imcq"` (set by `lectureCheckpoint.js`) puts a
  concept-matching IMCQ ahead of ExamSoft as the assigned template and style
  example, labelled "match this difficulty and reasoning depth". Other quizzes
  keep the ExamSoft-first order below.
- **Missed school questions become variant templates**
  (`engine/schoolMissVariants.js`): each independent `school-practice` miss
  with saved question text gets template id `V-<hash>`. `buildSchoolTemplatePlan`
  assigns it as that objective's top template with a same-pattern/new-case
  instruction (`resolveVariantTargets` content-matches unlinked misses to an
  objective) and `withVariantObjectives` (`quizLaunch.js`) gives those
  objectives up to a third of the quiz. Answers record `schoolVariantOf`; a miss
  is repaired after one correct variant and a second ≥1 day later in another
  session (a wrong variant restarts it). The lecture page shows how many misses
  are getting variants.

- `buildSchoolTemplatePlan` assigns each objective its best concept-matching
  school question as a template (rank: ExamSoft → school → homework → IMCQ →
  clicker) plus up to one supporting example per other source kind. The writer
  must record `templateId`, `retainedPattern` and `changedRelationship`.
- `styleProfilePrompt` adds aggregate stem length, sentence count, option-count
  distribution and lead-in/task-ending mix from the persisted style profile
  (`rxt-question-style-profile-v1`). ExamSoft, IMCQ and unlabelled school items
  are pooled into one `officialStyle`; homework and clicker are profiled
  separately.
- Which school examples a prompt shows (`selectStyleExemplars`, `mcq.js`):
  objective-linked items first (school code 100, stored link 50, word overlap ≤ 20),
  then items linked to the lecture being written for (+15; target lectures come
  from `targets.lectureIds` or the objectives' `linkedLecId`), then the rest of the
  block's bank for variety. Block scoping (`selectClinicalExamplesForBlock`) keeps
  items filed in the block plus items whose bank linking found it was taught there
  (`linkedBlockId` from `mappingProgress.scope.homeBlockId`), so CBSE-filed IMCQs
  that taught NB 3 are NB 3 examples.
- `SCHOOL_DIFFICULTY_CONTRACT` (default policy `school`) matches the inferential
  burden of relevant school examples; IMCQs are a task pattern, not a difficulty
  floor. Excess inference is rejected as `school_style_mismatch`. The
  `challenge` policy or an assigned `targetOrder` can require more depth.
- `withSchoolEmphasis` (`schoolEmphasis.js`) counts uploaded school questions tied
  to each objective by exact school code or stored link. Within the same learner
  status, more-tested objectives get questions first (lecture quizzes and exam
  practice). Word overlap never counts as emphasis.
- `QUESTION_CHOICE_CONTRACT` (every generation path) follows the template's option
  count (A–H and beyond) and writes full laterality/modality/region grids when the
  matching school item uses one; the five-letter JSON examples are shape only.
- `schoolStyleSimilarity` scores each saved exam question's format fit
  (length, sentences, options, clinical/data, ending). It is displayed only; it
  does not gate acceptance.

**Lecture evidence:** the writer, the independent reviewer and the key-blind solve receive the
whole lecture (slide pages separated by `\f`, objective-inventory slides dropped: a page listing three or more objective codes, not counting a footer line of bare codes that only tags a teaching slide, `isObjectiveIndexText`) up to
`COMPLETE_LECTURE_BUDGET` = 60,000 characters (`schoolAlignment.js`); above that they fall back
to per-objective retrieval (~2,800 characters per objective). Lecture quizzes and exam practice
both load page-delimited text, and exam practice fetches the lecture text even when
extracted facts already exist.

**Mastery ladder** (`masteryLadder.js`): each objective climbs Recall → Application (2 in a
row) → Discrimination (2 look-alike items, one confident) → Integration (two-step or cross-lecture)
→ Mastered (a correct retest on a later day: 1 day apart within a week of the exam, else 2).
Only independent answers with verified reasoning depth count; a miss drops one rung and the next
item is a repair variant; a confident miss (confidence 4–5) drops two rungs and the next item is a
misconception repair (the belief behind the wrong pick becomes the main distractor and the
explanation names it); a correct answer with confidence < 3 counts half. Discrimination items are
two-way when the lecture contrasts a pair and 3–4-way when it teaches 3+ competing options (each
non-key member ruled out by its own stem finding); the writer lists the set in `discriminationSet`
(the question JSON formats and the base writing rule list `discrimination` as a task type, and lecture-quiz evidence records the writer's `taskType`, falling back to the wording-based `classifyLeadIn` only when the question has none — before 2026-11-27 it always used the wording guess, so no answer could ever count as discrimination; `discriminationSetField` keeps it only with 3+ real letters including the key, and `shuffleChoices`
moves it with the choices), and the discrimination reviewer checks every member. `withLadderTargets`
points lecture quizzes and exam practice at each objective's next step (raising, never lowering,
other depth targets) and `ladderStepPrompt` tells the writer how to build that step. Shown per
objective in the lecture workspace (`MasteryLadderPanel`) and as school-weighted readiness on the
Exam high-yield panel.

**Objective parts** (`objectiveParts.js`, store `rxt-objective-parts-v1:{lectureId}`): an
objective such as "Clinically differentiate the psychotic disorders" covers several lecture
elements that its wording does not name. Before a lecture quiz, `ensureObjectiveParts`
(`objectivePartsLoader.js`) asks the question route once per lecture to split each objective into
up to 8 parts, each kept only when its quote is supported by the lecture text (`quoteSupported`
tolerates interleaved slide columns), and maps already-answered questions to parts so past
practice keeps its credit. Quizzes steer the writer to parts missed last time first, then untested parts (`nextParts`,
`objectivePartsPrompt`), and tag each accepted question with `objectivePartIds` (all parts it tests)
and `objectivePartId` (the first); answer events carry both. A **comparison item** — one whose answer
requires telling two or three parts apart — claims every part it tests (`validatedPartIds` keeps only
the question's own objective's parts, at most `MAX_PARTS_PER_ITEM` = 3) and counts as an attempt on
each of them (`partsOfEvent`). The split prompt keeps synonyms, abbreviations and rewordings as one
part. A part is **earned** after `PART_EARN_CORRECT` (2) independent correct answers with the latest
one correct and at least one of them from an item that tested that part alone (`focusedCorrect`, so a
lucky elimination on a comparison cannot earn it), and **struggling** when its latest answer was wrong
(`partCoverage`, `partStatus`).
An objective is not Mastered on the ladder, nor `ready` in the practice plan, until every part is
earned. A multi-part objective: counts toward first pass only once every part has been attempted
(`row.firstPassDone`, used by `lectureCompletion`). To make that reachable, quiz planning
(`buildAdaptiveObjectivePlan`) first gives one slot per never-answered part (`firstPassSlots`),
round-robin across objectives, and `partTargetsFor` hands the writer every open part in order (never a
part already written in the same quiz, including in-flight batches); the writer pairs parts the lecture
contrasts into comparison items. Sizing used to assume that pairing (one slot per two parts), but the
writer rarely paired, so first passes left parts open and needed extra sittings; since 2026-12-02 a
first pass is sized to finish in one sitting. Saved
questions are reused for a first-pass slot only when they test an open part, and a newly written
question for an objective with an open targeted part is rejected (`missedOpenPart`, issue
`missed_open_part`) unless it tests one, with feedback naming the part and its lecture quote; and while every remaining slot is owed to a part never answered (any such part, even one the objective's part targets skipped because a missed part took the target), an item on any other objective is rejected too (`unfilledFirstPassPart`). The part prompt also hands the writer each targeted part's lecture quote and slide (`taughtAs`), since excerpts are chosen per objective, not per part. An objective that already counts as mastered still gets slots for its parts never answered. The lecture Practice panel
shows "○ First pass: N/T objective parts answered · K questions left". Its quiz is one
auto-sized button (`NextQuizButton`, `engine/nextLectureQuiz.js`) with a line saying why: while
the first pass is open, "▸ First pass · K questions" (one per open part,
`firstPassQuestionsRemaining`, at most 20 per sitting); then "▸ Pass n/target · K questions" on
the objectives not yet right today, weakest first (at most 10); once today's pass is done or the
target is met, "↻ Review K due" for saved questions due (at most 10), else "▸ Weak spots" (two
questions per weak objective, 3–10), else "✓ Nothing owed today" with an optional 5-question set.
A fixed size is still available under "Custom size". No fixed question count is research-backed; sizing follows the successive-relearning criterion (stop when each objective has been right once that session) rather than a set number. Measured 2026-12-01 on
the 9 NB 3 lectures with part maps: 212 open parts, about 119 first-pass questions when paired. A multi-part objective is struggling only when more than half its parts
are (`partsSummary.mostlyStruggling`), so one miss marks one part; and gives fractional readiness
credit (`row.credit` = earned share; `blockLadderSummary.readyShare` and the block readiness
dashboard's "earned" figure). `PartsLine.jsx` shows "Parts 3/5 earned ✓ — ✓ earned · ✕ missed last
time · ◐ tested · ○ untested" in the ladder panel and objective chart; the lecture Progress tab's
`PartsProgressLine` shows parts earned this week vs last week (`lecturePartsTrend`). The
inventory is rebuilt when the lecture text changes; parts stay stable while it does not (the source
version hashes the lecture's words, so chunk pages and joined exam text agree). The exam page
(`ExamContainer` via `useObjectivesWithParts`), the CBSE dashboard (`useLecturePartsInventory`), Today
(`buildScheduleContext` gets `parts` from `useToday`, so the plan, week calendar and lecture rows
see them) and the block readiness dashboard attach the stored parts to every block objective, so their readiness, high-yield ladder and the
objective chart ("Parts x/y") apply the same rule; exam generation (`generation.js`) builds a
lecture's inventory when it is missing, steers each lecture batch to untested parts and tags
accepted questions.

**Reviewer quote checks:** the deterministic audit checks that the reviewer's quoted stem clue
(`clueQuotedFromStem` in `engine/questionDiscrimination.js`) and objective clause
(`objectiveAlignmentIssue` in `engine/objectiveOwnership.js`) are verbatim. A quote elided with
"..." passes only when every fragment (8+ characters) appears verbatim and in order. A reviewer
naming the assigned objective by its app ID instead of its code counts as the same choice. A review
reply that skips an item is retried in the next round rather than treated as a provider outage
(`isProviderFailure` in `quizLaunch.js`).

**Lecture-text gaps:** some uploads cannot support questions for every objective (content in
slide images, missing pages). Each finished quiz preparation reports the objectives it targeted
but ended with no question (`sourceGapOutcome` in `engine/objectiveSourceGaps.js`; provider
outages and cancelled runs report nothing), and the lecture quiz records it in
`users/{uid}/kv/rxt-objective-source-gaps-v1` (`stores/objectiveSourceGaps.js`). A covered
objective is cleared; one missed in two or more quizzes, with no answers yet and no re-extraction
since, counts as blocked (`lectureSourceGaps`). Blocked objectives show as a ⚠ notice on the
lecture page (`SourceGapNotice.jsx`, with **Re-extract with OCR**), as "⚠ blocked" on the lecture's
first pass in Today's plan and the week calendar, and as a block-wide list on Objectives →
Coverage (`blockSourceGapLectures`). Re-extract has a **Read slides as images (OCR)** option
(`forceOcr`, which skips native PDF text in `runOcrChain`), on by default for every re-extract.
With it on, an OCR failure stops the re-extract with the providers' errors and leaves the lecture
unchanged instead of falling back to native text, and a successful run records
`extractionDiagnostics.forcedOcr`. OCR tiers: Gemini OCR Cloud Function `geminiOcr` (`src/geminiOcrProxy.js`; first for any
signed-in PDF upload, uses the `GEMINI_API_KEY` secret) → native pdftotext (skipped when
`forceOcr`) → local marker server (`VITE_MARKER_LOCAL_URL`, default
localhost:8000) → Datalab Cloud Function `datalabConvert` (not deployed; needs the
`DATALAB_API_KEY` secret and `DEPLOY_DATALAB=1`) → Mistral (`VITE_MISTRAL_API_KEY`). Re-extraction stamps `contentUpdatedAt`, which retires older misses.

**Table-heading guard:** an objectives table's heading row ("Anxiety Disorders Lecture
Objectives Code Description") is never an objective, even when it borrowed the next row's school
code. `engine/objectiveTableHeader.js` (`isObjectiveTableHeader`: text ending in a run of column
words with two core column names, or made only of column words) drops it at lecture import
(`filterExtractedObjectivesQuality`) and standalone objective-document import, and
`selectLectureObjectives` leaves any stored heading row out, so it cannot block a lecture's first
pass, quiz targeting or Today's plan.

**Duplicate guard:** `toEntry` drops any objective an upload, import or re-extract is adding when
it repeats one the block already has (`isDuplicateObjective`: same wording allowing typos,
punctuation or truncation; same lecture or unlinked; never across distinct school codes or two
different lectures). Bulk and single lecture upload mark a lecture whose title already exists in
another block and skip it unless the learner explicitly includes it. The legacy merge-sync
(`pushAllLocalDataToCloud` / `pullAllDataFromCloud`) no longer union-merges terms, objectives or
lectures from the local shadow copy; the cloud is authoritative for them, which is what let deleted
blocks and objectives come back.

**Import a schedule** (⋯ → Import schedule, `ScheduleImportModal.jsx`): a BPM2 schedule `.md`, or a course calendar
`.ics` (`schedule/icsToSchedule.js`: "BPM3 Lecture 01" events become block BPM 3 in Term 3). Adds dated lecture slots,
dates lectures uploaded earlier that have none, and records IMCQs and quiz due dates. A block has one exam date, the next
exam still to come; import again after the midterm to point the plan at the final.

**Side menu order** (`logic/termOrder.js`): terms sort by number, unnumbered ones last, until one is dragged; then
the learner's order is kept (`position` on the term). Blocks drag within their term, sub-blocks within their group.
Alt+↑/↓ on a focused row does the same. The block actions below sit behind **Manage** at the bottom of the side menu.

**Add a term or block** (sidebar → Manage → "＋ New term or block…", `AddBlockDialog.jsx` +
`logic/addBlock.js`): creates an empty block in an existing term or a new one and opens it.

**Rename a block** (sidebar → Manage → "✎ Rename this block…", `RenameBlockDialog.jsx` +
`logic/renameBlock.js`): changes only the block's name in `rxt-terms`; its id, lectures, banks,
reports and practice history stay attached. The comprehensive-prep page (block id `cbse-prep`)
shows its block name as the heading, in session titles and on its bank-upload link, so renaming
it (e.g. to "BSCE Prep") renames the page.

**Delete a block** (sidebar → Manage → "✕ Delete this block…", `DeleteBlockDialog.jsx` +
`shell/logic/deleteBlock.js`): shows how many lectures and objectives go (and how many objectives
have practice on record), downloads a JSON backup (lectures with their text, facts and images, plus
the objectives), and deletes only after the block name is typed. Lectures and objectives
(`blockObjectives.removeBlock`, base doc and shards) are removed first and the term entry last, so a
failure leaves the block in place to retry. Exam sessions and answer evidence are kept. Deleted lectures are tombstoned (`rxt-id-tombstones`;
`readLectureTombstoneIds` reads both the legacy `{ oldId }` records and the plain ids written now).

**Reasoning depth and connections**

- First/second/third order are internal labels. An independent review checks
  the shortest choice-visible route, a unique key and the closest alternative
  (`questionDiscrimination.js`); a separate key-blind solve is required for
  objective quizzes.
- Third-order items are built from two source-quoted rules joined through one
  hidden intermediate (`thirdOrderConstruction.js`), anchored on reviewed
  objective connections (`objectiveConnections.js`, `sourceRelationships.js`).
- **Cross-lecture items.** A share of a set is written with two lectures' text
  and an integration contract (rule 1 from the primary lecture, rule 2 from the
  partner, joined through a hidden intermediate). An item counts only if its
  reviewed quotes (reasoning audit / key-blind solve) include text unique to each
  lecture; otherwise the slot refills normally (`crossLecture.js`).
  - **Exam practice** picks a school format in the launch modal
    (`assessmentFormats.js`): *Homework* = one lecture, no cross items; *IMCQ* =
    one week, ~40% cross items, partner from the same week; *ESoft* = a 2–3 week
    span (`week-range:A:B` scope), ~50% cross items, partner from anywhere in the
    span; *Custom* = any scope, 25%.
  - **Launch modal** (`ExamLaunchModal.jsx`, "New practice set") is three steps:
    1 Practice like (Homework · IMCQ · ESoft · Full NB exam), 2 one picker for
    that format (lecture, newest first · week, current week first · from/through
    week · blueprint test; `schoolWeeks` uses stored week numbers, else groups
    lectures into Monday–Friday weeks by date and scopes them as `date-range`), 3 question count (10/20/40 chips or typed) and Practice vs
    Timed exam (untimed by default; Full NB exam defaults to timed, 72 s each). A
    summary line gives lectures, objectives and the cross-lecture share. Focus,
    difficulty, concept drill, include-answered, name and any other scope sit
    under **More options**, opened automatically when the modal is launched for a
    repair target. Start, Prepare for later and Start-with-saved share one payload.
  - **Lecture quizzes** add ~20% cross items once every objective of the lecture
    has had a first pass, pairing it with an earlier lecture of the same block
    (`lectureQuizPartner.js`). Targeted retests stay single-lecture. Prepared questions are
    single-lecture, so `reserveWithCrossSlots` holds that share back from the prepared reserve and
    the generator is asked for exactly that many (`crossLectureNeeded`); before 2026-11-27 a full
    reserve started the quiz first and 0 of 211 answers from Nov 24–27 were cross-lecture.
  - **Partner choice** ranks candidates by school questions already linked to
    both lectures, then shared key terms (`atomTermIndex`, terms in more than six
    lectures ignored), then the partner's weak or untested objectives.
  - **Credit:** the writer names the partner objective its second rule comes from
    (`questionPlan.partnerObjectiveId`); if that id is one of the partner's real
    objectives the answer also counts for it and for the partner lecture, without
    touching the partner objective's parts. Ownership (allocation, parts, the
    key-blind solve) stays with the primary objective.

**Write my reasoning first** (`activeRecall.js`, `CoverOptions.jsx`): opt-in, off by
default. The **✎ Write my reasoning first: On/Off** switch sits above every question in
lecture quizzes, exam practice and timed exams (remembered per browser; *Turn off
reasoning first* under the box also turns it off). When on, the stem shows first and
the choices stay hidden until you type your answer and the linking reason in one
line, or press *Skip this time*. In practice, after the reveal your line sits beside
the question's own reasoning (plan link, deciding clue, partner lecture; school items
fall back to the explanation's first sentence) and you mark ✓ matched or ✕ missed.
In timed exams the timer keeps running while you write; your line shows under the
stem and again beside the question in the submitted review.
Nothing is graded by a model. Self-checks go to `selfCheckJournal` in learner
evidence and project per objective (`projectSelfChecks`).

**Linking uploaded school questions** (`semanticObjectiveMapping.js`, run from the
question-bank screen): two agreeing AI reviews on Ollama Cloud (DeepSeek first)
must cite an exact excerpt from the lecture and an objective linked to it. An
integrated IMCQ/ESoft item may link one objective in each of two lectures
(`secondaryLectureIds`, `curriculumMapping.crossLecture`), each quote from its
own lecture. Progress stores a fingerprint of the block's lectures and objectives;
if it changes, earlier unresolved questions are evaluated again on Resume.
You can also assign questions yourself (Exam → Banks → "Assign questions to
lectures", `QuestionBankManualLinks.jsx`): lecture plus up to two objectives is a
`user-confirmed` link; lecture only is `user-lecture-only` and automatic mapping may
then add objectives only inside that pinned lecture.
**Learning from your links** (`learnedLinks.js`): a homework section heading you have
consistently assigned to one lecture is learned for the block; unlinked questions under
that heading are pinned to it (`lectureLinkBasis: "learned-heading"`, no objective credit)
when you save a link and at the start of each mapping run. Automatic linking also sends
the reviewer up to 3 of your most similar objective-confirmed questions as
`learnerPrecedents` (hints only; the lecture quote is still required).
**Where a bank is linked** (`bankMappingScope.js`): each question's top lexical lecture
matches are soft votes (a verified or confirmed link counts double). The votes pick the
bank's home block: the filed block, unless another block in the same term clearly taught
it (≥ 3 votes, ≥ 25% of voters, ≥ 2× the filed block); banks filed under CBSE Prep link
to the block that taught them. They also pick focus weeks by format (`bankFormat`):
homework and IMCQ one school week (≥ 40% of votes), ESoft a 3-week window (≥ 55%).
School week = the lecture's week number, else its Monday–Friday week. Focus-week
lectures are offered to the reviewer first (`focusLectureIds`); every objective link
still needs the quoted two-pass review. After the AI pass, **week rescue**
(`weekRescueMatch`) links still-unlinked questions to a focus-week lecture when one
lecture's distinctive content clearly wins (score ≥ 60, ≥ 20 ahead and ≥ 1.6× the
runner-up): lecture only, `content-matched`, `lectureLinkBasis: "bank-week-content"`,
no objective credit. **Cross-block routing** (`routeUnlinkedQuestions`): cumulative
quizzes test several blocks, so before the AI pass each unlinked keyed question whose
top lexical lecture (≥ 2 body-evidence terms) is in another same-term teaching block is
checked against that block instead (`onlyKeys` + `crossBlock` on the resume, which keeps
the bank's recorded home scope); the home pass takes the rest. The mapping save compares
choices by key (`sameChoices.js`) because Firestore does not keep map key order; an
order-sensitive compare used to drop most results after the first save. Exam → Question
banks → **Re-link all banks**
(`RelinkQuestionBanks.jsx` / `relinkQuestionBanks.js`) runs this for every keyed bank one
at a time (a failure pauses that bank and moves on); **Link N unlinked banks** runs it only
for banks that still have a keyed question without a lecture (`unlinkedBankFilenames`). The AI
mapping route (`createCurriculumReviewer`, `CURRICULUM_ROUTES`) is Ollama Cloud quality →
escalation → routine, then the Gemini API, then the Claude CLI on the subscription (never Codex);
any failure on one route, including an unparseable reply, moves on to the next, and the error
names every route only when all have failed; each bank's status shows its home
block, focus weeks and week-rescued count, and its Resume/Recheck button uses the same path.

**Exam material for another block** (`bankExamBlocks.js`, `BankExamMaterial.jsx`): a quiz
given during one block can test an earlier block's lectures (IMCQ 7–9 and ESoft 7–8 are
NB 3 quizzes on NB 2 neuro and behavioral lectures). Each bank row has "Also exam material
for [block]", saved as `examBlockIds` on the bank's meta entry. A marked bank is listed in
that block's question banks and counts as that block's clinical/style exemplar
(`selectClinicalExamplesForBlock`, `readClinicalAnalysesForBlock`); its lecture and objective
links still go to the lectures its questions test. The linking status is looked up by
filename, so it shows under any block that lists the bank.

Pipeline details and live-run notes: [docs/question-preparation-pipeline.md](docs/question-preparation-pipeline.md),
[docs/question-writing-standard.md](docs/question-writing-standard.md),
[docs/quality/](docs/quality/).

## Review spacing

Lecture reviews are exam-aware (`src/engine/examSpacing.js`). With an exam date
set, the longest gap between reviews is about a third of the days left (7 days
out → every 1–2 days; 30 days out → up to 10), and the last review lands on the
day before the exam. This applies to activity logs (`completionLog.computeReviewDates`),
slides-and-notes model reviews (`modelRetrieval.gradeModel` / `selectDailyModels`,
which also pull older stored dates forward), and the lecture dashboard's
"next review" (`lectureReviewTiming`). Without an exam date the old fixed
1/3/7/14/30-day spacing still applies.

The Today tab opens with a Monday-first week calendar (`features/today/WeekCalendar.jsx`,
logic in `weekCalendar.js`). Past days list a "Studied" group first: every
lecture answered that study day, with ✓, questions answered and accuracy
(`studiedLecturesByDay` reads the learner evidence journal, credits an answer
without a lectureId through its objective's lecture, and uses the personal
study day, so a 2 a.m. session counts toward the day before). A lecture studied
today outside the frozen plan (working ahead or backwards) takes the slot of the
last planned first pass not yet touched today (`withStudiedSwaps`; reviews keep
their slots), counts toward today's done/planned by the same rule as a planned
item, and shows under "Studied today"; the displaced lecture is listed as
"↪ Carried over to the next plan" (its first pass stays in the backlog). Work with
no slot left shows as "Also studied today" and "+N extra". Today's calendar box
and the plan list (`TodayPlan`) share the same swapped queue. Lectures given
that day but not studied follow under "Given" with first-pass status
(✓ done · ◐ in progress · ○ not started). A past weekend day is shown when
anything was studied on it. From today to the
day before the exam, `planStudyLoad` plans each day under a daily limit
(default 6 lectures, 4–8 selectable and stored per block as
`rxt-daily-limit:{blockId}`): lectures given that day go on that day first;
catch-up first passes follow, oldest first, sharing at most half the limit a day
with them; then reviews (↻). With an exam date, reviews are passes counted the
successive-relearning way (`engine/relearningPasses.js`, `lecturePasses`): a pass
is one study day on which every objective of the lecture was answered correctly
at least once without help; the first pass is pass 1. The review quiz asks only
the objectives not yet right today, weakest first (`passFocusObjectiveIds`), so a
miss is asked again until it is right and a strong lecture's pass costs about one
question per objective. A lecture is weak (⚠) when first-answer accuracy over its
last two review days is under 70% or dropped 15 points or more (before any
review: first-pass accuracy under 70%); re-asks after a miss never count toward
that. Every lecture gets pass 2 (required) and pass 3 (target); weak lectures also
get pass 4. Passes are spaced about 15% of the days left apart (at least a day);
pass 3 and later sit in the last days before the exam, and a pass never lands on
or before the day of the pass it follows. When a day is full, pass 2 goes first,
then weak lectures' pass 3, then everyone else's pass 3, then pass 4; lectures
whose pass 2 cannot fit are listed under "⚠ No room before the exam for a second
pass" (third and fourth passes that cannot fit are simply left off, with no
warning). A review on Today's plan reads "pass 2/3 · N objectives left today" and is
done only when every objective has been right once today; calendar rows show the
pass number (2/3). Without an exam date, or for a lecture with no objectives,
reviews keep the older fixed review days ordered by need from `lectureReviewNeed`
(lectures with ≥80% accuracy and nothing struggling get none); those may move two
days earlier or one later and are dropped, lowest need first, when no day has room.
First passes that cannot fit are listed for skimming. Rows are one line (code,
short title, accuracy, origin day); ‹ › pages between weeks; Start opens the
day's first item.

## Environment variables (client)

Copy `.env.example` → `.env.local`.

| Var | Required | Use |
|-----|----------|-----|
| `VITE_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_STORAGE_BUCKET`, `_MESSAGING_SENDER_ID`, `_APP_ID` | yes | Firebase app config |
| `VITE_RXTRACK_ADMIN_UIDS` | no | comma-separated uids allowed into admin/diagnostics screens |
| `VITE_MISTRAL_API_KEY` | no | Mistral OCR fallback |
| `VITE_MARKER_LOCAL_URL` | no | local Marker OCR server |
| `VITE_DATALAB_URL`, `VITE_DATALAB_API_KEY` | no | direct Datalab OCR (dev) |
| `VITE_FOCUSHUD_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | no | focus-hud activity signals (separate Firebase project) |
| `VITE_FIREBASE_EMULATORS` | dev | `1` routes Auth/Firestore/Storage to local emulators |
| `VITE_DEV_USER_ID` | dev | skips sign-in in dev builds (no auth token — reads fail rules; prefer emulators) |

## Commands

```sh
npm run dev          # Vite dev server
npm test             # Vitest (all suites)
npm run lint
npm run build
npm run bridge:check # is llm-bridge reachable?
cd functions && npm test
```

Other scripts: `style:dataset`, `sync:struggle[:watch]`
(Anki Struggle Tracker sync), plus audits/benchmarks in `scripts/`.

## Driving the app against the emulators

`VITE_DEV_USER_ID` skips Google OAuth but has no auth token, so every Firestore
read is rejected by the rules and the app boots empty — useless for verifying UI
in a browser. Run against the local emulator suite instead:

```sh
firebase emulators:start --only auth,firestore
VITE_FIREBASE_EMULATORS=1 npm run dev
```

`VITE_FIREBASE_EMULATORS=1` routes Auth, Firestore and Storage to
127.0.0.1 (`src/firebase.js`), so a session never reads or writes the live
account. Seed fixtures straight into the emulator's REST API at the paths in
[Data model](#data-model-firestore).

## Roadmap status

Current direction: the [Learning Hub plan](docs/plans/2026-09-21-learning-hub-architecture.md)
(lecture → objective → mechanism → patient reasoning → retrieval → transfer →
spaced repair), driven in practice by exam readiness: NB Exam 2 toward an
80% per-test goal. The original SP0–SP3 roadmap
([med-teach-cycle design](docs/superpowers/specs/2026-07-18-med-teach-cycle-design.md))
is superseded.

| Area | Status |
|------|--------|
| Firebase backend (was SP0) | **Done** |
| Modular shell, monolith removed (was SP1, [PLAN.md](PLAN.md), historical) | **Done** (last legacy component, `DeepLearn.jsx`, removed 2026-11-24) |
| Source-grounded question prep: review, blind solve, discrimination, repair | **Done**, under continuous tuning (`docs/quality/question-baseline.md`) |
| School-style calibration (templates, style profile, difficulty contract) | **Done**; ExamSoft and IMCQ pooled into one style profile |
| Integrated exam tab: prepared sets, reserve refill, timed 72 s/question, tutor mode, persisted choice elimination | **Done** |
| Weak-concept repair loop, focused drills, delayed retests | **Done** |
| Objective connection maps + third-order construction (within a lecture) | **Done** (2026-11-23) |
| Objective parts: objectives that span several lecture elements are split into source-quoted parts; quizzes target missed then untested parts; parts are earned at 2 correct (latest correct, one from a single-part item), give fractional credit, gate first pass, and Mastered requires every part earned; comparison items credit every part they test | **Done** (2026-11-26; earned/struggling/credit rules 2026-11-29; comparison items 2026-12-01) |
| Duplicate prevention: objective writes drop new copies, uploads flag lectures already in another block, legacy sync no longer resurrects deletions | **Done** (2026-11-26) |
| Delete a block from the sidebar, with a backup download and typed-name confirmation | **Done** (2026-11-26) |
| Requested quiz length is filled: objectives whose lecture cannot support a verified third-order or connection item fall back to reviewed second-order items after 2 depth rejections; refill continues while rounds still yield questions (bounded by the time budget and 3 empty rounds); a short quiz names why: the top review outcomes plus the writer's own shortfall words ("Writer said: …"), even when the gap is also filed as a source gap | **Done** (2026-11-25; reason line 2026-12-03) |
| Lecture checkpoints, school alignment on exam results | **Done** (2026-11-23/24) |
| Learned question links (headings + precedents), manual linking, score-report upload, high-yield panel | **Done** (2026-11-24) |
| Question pool never evicts saved questions (old 150/lecture and 30-lecture caps removed; evicted lectures restored from surviving shards) | **Done** (2026-12-17) |
| Cloud question bank: full reviewed bank per lecture built by Cloud Functions after upload, daily top-up, spend cap | **Done** (deployed 2026-12-17) |
| Slide-coverage guarantee (per-slide inventory, questions for slides no objective covers, coverage view) | **Not started** (phase 2) |
| Mastery ladder (per-objective rungs, discrimination step, delayed retest, readiness) | **Done** (2026-11-24); live behaviour still to be observed |
| NB Exam 2 scope + subject weighting, pre-test 80% validation | **Done**; live accuracy still being measured |
| Cross-lecture integration questions: exam practice by school format (Homework 0% / IMCQ 40% / ESoft 50% / Custom 25%), lecture quizzes 20% after the first pass, ranked partners, partner-objective credit | **Done** (2026-11-24, formats and lecture quizzes 2026-11-26; lecture-quiz reserve fix 2026-11-27 after measuring 0 cross-lecture answers) |
| Write my reasoning first (opt-in switch in quizzes and exams): commit an answer and reason before the choices show, then self-check ✓/✕ against the question's reasoning | **Done** (2026-11-26); self-checks recorded, not yet shown on dashboards |
| Capacity-planned Today (daily limit, need-ranked reviews, Today's plan queue, projected score, mixed timed exam, CBSE daily set) | **Done** (2026-11-25) |
| Lecture Companion phase 1: conceptual units, read → rebuild → check loop, unit micro quiz and clinical checkpoint, coverage vs mastery; miss reasons are multi-select with U (not studied) and T (retrieval) codes and a ◇ unstudied suggestion | **Done** (2026-12-03) |
| Lecture Companion phase 2a: spaced recall timer (5 min → 15 min by default, longer checks configurable), countdowns, due alerts, browser notifications, Today rows, cross-device schedule | **Done** (2026-12-03) |
| Lecture Companion phase 2b: Too Hard guided walkthrough (6 steps, assisted), weakness retest (fresh questions, misconceptions first), mastery dashboard (unit rows + objective matrix), lecture mastery exam (15–25), misconception tracking | **Done** (2026-12-03) |
| Lecture Companion phase 3a: targeted Anki cards from weak spots (preview, AnkiConnect add or import file, duplicate check) | **Done** (2026-12-03) |
| Lecture Companion phase 3b: Obsidian/TaskNotes export (zip, note, or Local REST API write after approval) | **Done** (2026-12-03) |
| Lecture Companion phase 3c: links between lectures (related units, related weak spots in retests and the mastery exam) | **Done** (2026-12-03) |
| Lecture Companion phase 3d: learning analytics over time (per lecture and per block: independent vs assisted accuracy, recall pass rate, coverage, error-code mix) | **Done** (2026-12-03) |
| Lecture Companion simple-card redesign: one centred card with six action rows, recall chip in the header, every heavier surface in a focused modal sheet | **Done** (2026-12-04) |
| Lecture Companion: study a slide range you pick (units optional, next-range offer) and skip filler slides automatically (title, warnings, objectives, reading lists, closing, blank; un-skip per lecture) | **Done** (2026-12-04) |
| Lecture Companion: explain each concept in three short written answers, background grading, FSRS memory checks that leave once learned (branch `claude/explain-answers`, not live; prompt writing off by default) | **Built, not deployed** (2026-12-24) |
| Lecture Companion: recall as closed-book question sets (auto-scored 5/15 min checks), section control (Slides a–b ‹ › Done ✓), quiz and recall never greyed out | **Done** (2026-12-04) |
| Lecture Companion: no in-app slide reader (pick slides → Done → questions), AI units opt-in, study time from select to Done | **Done** (2026-12-04) |
| Concept bar per lecture (main concepts solid / shaky / weak / untested, quiz the weakest) | **Done** (2026-12-16) |
| Predicted vs real score: daily projected-score snapshots matched to school results, gap per result and mean gap | **Done** (2026-12-16); needs a few school results after this date to mean anything |
| Question reserve for every upcoming lecture in Today's plan order (one full quiz each first), quizzes open instantly from saved questions | **Done** (2026-12-16) |
| "Do this next" button on Today (only tasks whose questions are ready) + "N lectures ready" | **Done** (2026-12-16) |
| Concept map per lecture (stored connection map, coloured by concept status; background map build when missing) | **Done** (2026-12-16) |
| Shared access for another user | **Not started** (needs a rules/auth design) |

## Other docs

- [`docs/`](docs/) — question pool, question-writing standard, preparation
  pipeline, mental-model retrieval, struggle-task bridge, focus-hud signal
- [`docs/study-protocol/`](docs/study-protocol/) — the flow-state study protocol the app implements
- [`docs/plans/`](docs/plans/) — dated design plans (historical once shipped)
- [`src/shell/features/README.md`](src/shell/features/README.md) — feature-dir import rules
