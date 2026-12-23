<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<h1 align="center">Lianjita · 练吉他</h1>

<p align="center">
  Pad-first daily guitar practice workspace, skill-bound 3D card battles, and asynchronous AI + human mentor teaching desk.<br />
  Built for horizontal iPad (<code>1366x1024</code>) and desktop browsers with React 19, TypeScript, Vite 6, Web Audio API, PWA, and Node.js <code>node:sqlite</code>.
</p>

<p align="center">
  <a href="https://lianjita.com"><img src="https://img.shields.io/badge/Live%20Demo-lianjita.com-c84b31.svg?style=flat-square" alt="Live Demo: lianjita.com" /></a>
  <a href="https://github.com/jiangweiken22-cmd/guitar-arena/actions/workflows/ci.yml"><img src="https://github.com/jiangweiken22-cmd/guitar-arena/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
  <a href="https://github.com/jiangweiken22-cmd/guitar-arena/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/Release-v1.0.0-c84b31.svg?style=flat-square" alt="Release v1.0.0" /></a>
  <a href="https://jiangweiken22-cmd.github.io/guitar-arena/"><img src="https://img.shields.io/badge/Video%20Walkthrough-14%3A42%20%C2%B7%201080p-2a7f62.svg?style=flat-square" alt="Video Walkthrough 14:42 1080p" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-1f8a5b.svg?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <strong>Try it online:</strong> <a href="https://lianjita.com"><strong>https://lianjita.com</strong></a> (horizontal iPad <code>1366x1024</code> or desktop browser recommended; register on the landing page to explore the student workspace)
</p>

---

## Full product walkthrough video (`14:42` · 1080p with audio)

Click the cover below to open the [online streaming player](https://jiangweiken22-cmd.github.io/guitar-arena/?lang=en) with interactive chapter jumps, or download the full `1920x1080 @ 30fps` MP4 asset directly from [GitHub Release `v1.0.0`](https://github.com/jiangweiken22-cmd/guitar-arena/releases/tag/v1.0.0).

<p align="center">
  <a href="https://jiangweiken22-cmd.github.io/guitar-arena/?lang=en">
    <img src="./docs/media/video-cover-zh.jpg" alt="Watch the Lianjita 14:42 1080p product walkthrough video" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://jiangweiken22-cmd.github.io/guitar-arena/?lang=en"><strong>Stream online with chapters (GitHub Pages)</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/jiangweiken22-cmd/guitar-arena/releases/download/v1.0.0/Lianjita-Overview-ZH.mp4"><strong>Download 1080p MP4 (144 MB)</strong></a>
  &nbsp;·&nbsp;
  <a href="https://lianjita.com"><strong>Open Live Demo (lianjita.com)</strong></a>
</p>

**Chapter timestamps (`14:42` / `881.73s`):**
- `00:00` Beginner first-year dropout (90%), the three-week barrier, and solo practice blind spots
- `00:48` Why remote guitar learning stalls, offline 1-on-1 capacity limits, and the Pad + mentor setup
- `01:47` Student home: daily 3-step guide, 4-node practice path, streak stats, and practice calendar
- `02:42` Practice toolbox (microphone pitch tuner & Web Audio metronome) and full-screen focus score view
- `03:44` Short-video check-in, 5-step AI diagnostics, and side-by-side AI + human teacher timestamped notes
- `04:48` Online AI guitar tutor, 7-chord real-audio fretboard, and 6-mode interactive fretboard trainer
- `05:53` 62-node 6-branch guitar skill tree, classmate co-practice, and teacher/family physical gift shop
- `06:55` Qinling Battle card game: 200 skill-bound 3D cards, 15-pt stakes, card wagers, and practice loop
- `08:37` Mentor desk: 5-KPI overview, priority queue, and second-level student practice profiles
- `09:46` Batch task assignment, 4 remote micro-prescription templates, `[M:SS]` video grading, and 9-skill demos
- `11:00` Evidence-backed D-to-S skill rating, AI supervision dashboard, and class-wide bottleneck clustering
- `12:15` How Lianjita compares with audio-only apps, static tab libraries, and live 1-on-1 video tutoring
- `13:25` Current technical limits and summary

---

## Why guitar beginners quit and why remote teaching stalls

Market research published by Fender shows that roughly 45% of guitar buyers are first-time players, yet 90% put the instrument down within their first year. Most learners do not quit from a lack of musical ear; they stall during the first two or three weeks when steel strings hurt their fingertips, chord transitions lag behind the beat, and six days of solo practice between weekly lessons feel isolated. Motor-skill research consistently shows that 10 to 20 minutes of focused daily practice consolidates finger memory during sleep far better than a two-hour weekend cram session right before class.

Learning guitar remotely is harder than learning keyboard instruments because tone quality depends on physical details that beginners cannot spot while looking down at the neck:

- **Posture and fretting blind spots**: If a student collapses a left-hand finger joint, presses too far behind the fret wire, wraps the thumb awkwardly, or brushes an adjacent open string, chords buzz or go dead. Watching a pre-recorded video rarely tells a child which finger is muting the first string.
- **Limits of audio-only scoring games**: Gamified listening apps check whether a pitch sounded near a beat, not how the player produced it. Beginners often pass levels with bent wrists, stiff forearms, or wrong fingerings that become hard to unlearn later.
- **High cost and low capacity of live 1-on-1 lessons**: Qualified offline guitar teachers in major cities charge 300 to 600 RMB per hour and can comfortably teach only 5 to 7 individual students a day, mostly packed into weekends. Live 1-on-1 online practice platforms carry the same unit-labor bottleneck and fixed scheduling friction, while families in smaller counties and remote towns often have an acoustic guitar at home and no trained teacher nearby.
- **Scattered chat-group homework**: Sending practice clips in group chats buries videos under daily messages, expires files within days, and leaves teachers typing repetitive reminders without second-level timestamps or longitudinal skill records.

---

## How Lianjita works

Lianjita requires only an ordinary acoustic guitar and an iPad or web browser (no proprietary smart-guitar hardware). It pairs a horizontal Pad daily practice space with an asynchronous workflow between an online AI assistant and a human guitar mentor:

1. **Lower daily startup friction**: Opening the Pad puts tuning, warmups, a 4-node daily mission path, full-screen sheet reading, a Web Audio metronome, and a session timer in one place so a 10-to-20-minute daily habit is easy to start.
2. **Resolve practice blockers the moment they happen**: When a chord buzzes mid-week, the learner checks the 7-chord real-audio fretboard or asks the AI guitar tutor for a step-by-step fix and micro-drill. Every AI conversation is saved to the mentor's dashboard for review.
3. **Combine AI pre-screening with human teacher judgment**: After practicing, the learner uploads a 20-to-30-second horizontal video clip. A 5-step AI check adds clickable timestamped observations on posture, hand placement, and transitions first. The human mentor opens the pre-screened clip, inserts exact `[M:SS]` markers, confirms D-to-S skill ratings, and sends batch micro-prescriptions to students sharing the same bottleneck, allowing one good teacher to guide many more remote learners cleanly.

---

## Interface galleries

### Gallery 1: Pad daily practice, dual video review, and mentor workbench

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-01-student-home.jpg" alt="Student 3-column home with 4-node daily path, Panda stage, daily challenges, and streak stats" width="100%" />
      <p><strong>1. Student 3-column home &amp; 4-node daily path (<code>/#home</code>)</strong><br />Designed for a <code>1366x1024</code> horizontal Pad viewport: active piece progress at the top, the 4-node daily route (Plucking Warmup, Chord Magic, Today's Play, Daily Chest) and interactive Panda stage in the center, and daily challenges plus streak counters on the right.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-02-practice-focus.jpg" alt="Practice room with staff and six-line TAB score, independent timer, Web Audio metronome, and one-tap tuner" width="100%" />
      <p><strong>2. Practice room: score view, timer &amp; metronome (<code>/#practice</code>)</strong><br />Displays staff and six-line TAB with solfege cues alongside an independent 20-minute practice timer, offline Web Audio metronome, one-tap microphone tuner, and a full-screen Focus Score mode built for music stands.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-03-video-review.jpg" alt="Short practice video review showing timestamped AI strengths and improvements above the human teacher's separate comment" width="100%" />
      <p><strong>3. Dual AI + human mentor timestamped video review (<code>/#video</code>)</strong><br />Splits AI feedback into clickable <code>▶ M:SS</code> timestamps for strengths (posture, right-hand stability, transitions) and areas to fix (left-hand fingertip angle, neck tilt), with the human teacher's verified written verdict displayed in its own block below.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-04-teacher-workbench.jpg" alt="Mentor workbench with 5 KPI cards, high/medium/low priority queue, and live class activity feed" width="100%" />
      <p><strong>4. Mentor priority dashboard &amp; multi-student desk (<code>/#teacher</code>)</strong><br />Surfaces pending videos, due tasks, unpracticed students, unverified skills, and pending gifts across 5 KPI cards, sorting daily actions by priority alongside a real-time class activity stream.</p>
    </td>
  </tr>
</table>

### Gallery 2: Qinling Battle card game and self-reinforcing practice loop

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-05-qinling-card-skill.jpg" alt="3D Qinling battle card #047 Little Flame Drummer bound to Open-String Control with +2/+2 skill boost and 3-tier awakening tasks" width="100%" />
      <p><strong>5. Skill-bound 3D card detail: Little Flame Drummer #047</strong><br />Binds card <code>#047</code> directly to the real guitar technique <em>Open-String Control</em>. Teacher grades and faction attributes raise its stats by <code>+2/+2</code> (from <code>4/3</code> to <code>6/5</code>), paired with three awakening tasks and a direct shortcut to practice that technique.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-06-qinling-wager-modes.jpg" alt="Opponent 8-card lineup preview and dual match modes: 15-point stake match and 0-point card-capture match" width="100%" />
      <p><strong>6. Opponent 8-card preview &amp; dual stake formats</strong><br />Shows the opponent's 8-card lineup and average mana cost before offering two competitive formats: the <strong>15-Point Stake Match</strong> (<code>±15 pts</code>, zero card loss, locked below 15 points) and the <strong>Card-Capture Match</strong> (playable at <code>0 pts</code>, <code>±1 card</code>).</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-07-qinling-battle-board.jpg" alt="Six-string soundhole battle board comparing an upgraded 3/4 card against an unpracticed 1/2 copy of the same card" width="100%" />
      <p><strong>7. Six-string soundhole battle board: <code>3/4</code> boosted vs <code>1/2</code> base card</strong><br />Puts the practice gap on screen in turn 1: the mentor's technique-boosted 1-mana spirit enters at <code>3/4</code> while the unpracticed copy of the exact same card sits at <code>1/2</code>, backed by 2-mana faction hero powers and up to 6 mana crystals.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/media/shot-08-qinling-feedback-loop.jpg" alt="Post-match result modal deducting 15 points and highlighting the Go Practice to Upgrade Card Strength button" width="100%" />
      <p><strong>8. Post-match <code>-15 pts</code> settlement &amp; return-to-practice prompt</strong><br />Losing a stake match deducts <code>15</code> points and highlights the <strong>Go Practice to Upgrade Card Strength</strong> button, turning point consumption and competitive losses into immediate motivation to pick up the guitar.</p>
    </td>
  </tr>
</table>

---

## Student workspace features

- **Daily 4-node path & practice calendar (`/#home`, `/#calendar`)**: Breaks daily practice into a 3-step guide and a 4-node route (`拨弦热身` Plucking Warmup, `和弦魔法` Chord Magic, `今日弹奏` Today's Play, `每日宝箱` Daily Chest). The right rail tracks 3 daily challenges, a weekly 5-session stage challenge, and streak/minute totals. The monthly calendar marks practice days with stars and lessons or recitals with musical notes, and supports family schedule memos and makeup check-ins.
- **Offline Web Audio metronome & microphone pitch tuner**: Built into the practice toolbox modal without external apps. The tuner provides a `-50` to `+50` cent needle gauge, auto string detection, clickable reference tones for all 6 standard strings (`6E 82Hz`, `5A 110Hz`, `4D 147Hz`, `3G 196Hz`, `2B 247Hz`, `1E 330Hz`), live microphone pitch pickup, and a Guitar Sound Lab. The Web Audio metronome runs offline with `2/4`, `3/4`, and `4/4` time signatures, adjustable BPM, tone presets, and volume control.
- **Focus score reader & independent session timer (`/#practice`)**: Includes a collapsible 30-second chord warmup (`Em / Am / C / G / D / Dm`), dual staff + six-line TAB sheets with solfege pitch cues, personal sheet uploads, and an independent 20-minute timer that advances random spirit discoveries (`1/12`). Tapping **Focus Score** switches the Pad into a distraction-free full-screen score view with zoom controls and a compact floating bottom bar (metronome, BPM `+/-`, timer, volume, save).
- **AI guitar tutor, 7-chord audio fretboard & 6-mode fretboard trainer (`/#teacherBoard`)**:
  - **Online AI guitar tutor (`qwen3.8-flash`)**: Offers 5 common beginner question chips (such as muted 1st string on C major, slow chord switches, sore fingertips, reading TAB numbers, and noisy strumming) plus free-text questions, returning a concise diagnosis, numbered action steps, and a short micro-drill while syncing the thread to the mentor's AI Supervision board.
  - **7-chord audio reference fretboard**: One-tap switching across `C / G / Am / Em / F / D / Dm` with finger numbering (`1-4`), muted-string `x` markers, common posture pitfalls, suggested BPM drills, and real strum or arpeggio audio playback.
  - **6-mode interactive fretboard trainer**: Full 6-string `0-11` fret clickable neck supporting Note-to-Fret, Fret-to-Note, Position Intervals, Interval Finder, Random Keys, and Chord Inversions across chromatic or circle-of-fifths ordering.
- **5-step short-video analysis & dual timestamped feedback (`/#video`)**: Guides learners to shoot a 20-to-30-second horizontal MP4/MOV/WebM clip with both hands clearly lit, runs a 5-step pipeline (extract audio/frames, upload, local pitch/rhythm measurement, audio cue summary, multi-dimensional diagnostic), and pairs clickable `▶ M:SS` AI notes with a dedicated human teacher comment block.
- **62-node 6-branch guitar skill tree & offline gift shop (`/#skills`, `/#skillTreeFull`, `/#growth`, `/#shop`)**: Built around a university guitar association syllabus structure (modeled on the Fudan Guitar Association textbook curriculum), mapping **62 skill nodes and 63 branch connections** across 6 routes: Fundamental Aptitude (`4`), Basic Single Notes (`7`), Basic Finger Strength (`8`), Basic Chords (`9`), Finger Speed (`13`), and Arm/Wrist Elasticity (`21`). Points earned from practice redeem for Panda stage outfits, item crafting, and real-world **Teacher Gifts** and **Family Gifts** fulfilled by teachers and parents.

---

## Qinling Battle card game and positive feedback loop

Qinling Battle (`/#friends`) connects directly to the student's practice records and teacher skill grades rather than acting as a detached mini-game:

```text
  [1] Real guitar practice (timed score sessions + daily check-in + peer co-practice + video review)
         |
         +--> Earns practice points + opens the Daily Chest (1 guaranteed free 3D spirit card per day)
         +--> Mentor grades 9 core guitar techniques (D to S) + student allocates 4 practice attributes
                                |
                                v
  [2] Permanent skill-driven card upgrades (zero pay-to-win; cards grow stronger only through practice)
         |  - Technique grade adds up to +2 ATK / +2 HP on cards bound to that skill
         |  - Faction attributes add up to +3 ATK / +3 HP / -1 Mana (on 4+ cost cards) / Hero Power +N
         |  - A single main-faction high-cost card reaches up to +5 ATK / +5 HP / -1 Mana
                                |
                                v
  [3] Six-string soundhole card battles & point sinks
         |  - 15-Point Stake Match (+15 / -15 pts, auto-locks below 15 pts)
         |  - Card-Capture Match (0 pts entry, +1 / -1 card wager)
         |  - Star-String Summon Altar (50 pts per new card summon)
                                |
                                v
  [4] Losing points to a boosted deck or saving 50 pts for a summon sends the learner back to the guitar
```

### Six guitar factions, keywords, and 9 bound techniques

All **200 3D storybook spirit cards** belong to 6 guitar factions across 8 fantasy spirit tribes, and cycle by card number across **9 core guitar techniques** (`单音音高` Single-Note Pitch, `空弦控制` Open-String Control, `旋律衔接` Melody Transitions, `和弦弹奏` Chord Playing, `和弦转换` Chord Switching, `下扫弦` Down-Strum, `上扫弦` Up-Strum, `旋律连贯` Melody Continuity, `节奏扫弦` Rhythm Strumming):

| Faction | Keyword | Battle effect | 2-Mana Hero Power | Linked guitar techniques |
| :--- | :--- | :--- | :--- | :--- |
| **Fingerstyle** (`指弹`) | **Combo** (`连击`) | Gains `+1 ATK` on entry when played as the 2nd or later card in a turn | **Fingertip Harmonic**: Deal 1 damage to the enemy hero and give a friendly spirit `+1 ATK` this turn | Single-Note Pitch, Melody Transitions, Melody Continuity |
| **Strum & Sing** (`弹唱`) | **Harmony** (`协奏`) | Restores `2 HP` to your hero on entry | **Warm Chorus**: Restore `2 HP` to your hero and give a random friendly spirit `+1 HP` | Chord Playing, Chord Switching, Down-Strum |
| **Classical** (`古典`) | **Ensemble** (`重奏`) | Gains `+1/+1` on entry if you already control another friendly spirit | **Nylon Chant**: Grant `+2` armor HP to your hero, plus `+1 HP` to a friendly spirit if present | Open-String Control, Single-Note Pitch, Melody Continuity |
| **Ukulele** (`尤克里里`) | **Swift** (`轻灵`) | Rush: can attack enemy spirits immediately on the turn it enters play | **Breeze Strum**: Summon a `1/1` Sea-Breeze Spirit with Swift | Up-Strum, Down-Strum, Rhythm Strumming |
| **Bass** (`贝斯`) | **Low Resonance** (`低鸣`) | Guard/Taunt: enemy spirits must attack spirits with Low Resonance first | **Root Shield**: Give a friendly spirit `+2 HP` and Low Resonance (or `+2 HP` to hero if empty) | Open-String Control, Rhythm Strumming, Melody Transitions |
| **Electric Guitar** (`电吉他`) | **Distortion** (`失真`) | Deals `2` direct soundwave damage to the enemy hero on entry | **Overdrive Bend**: Deal `2` piercing damage directly to the enemy hero | Chord Switching, Melody Continuity, Rhythm Strumming |

### Exact practice-to-card stat formulas

1. **Per-card teacher technique grade bonus (applies across all factions)**:
   - Unmastered: `+0 / +0` · Tier `D`: `+0 ATK / +1 HP` · Tier `C`: `+1 ATK / +0 HP` · Tier `B`: `+1 ATK / +1 HP` · Tier `A`: `+2 ATK / +1 HP` · Tier `S`: **`+2 ATK / +2 HP`**.
2. **Main-faction 4-attribute resonance (stacks onto cards matching the student's chosen main faction)**:
   - **Rhythm -> Attack**: `+min(3, floor((rhythm + 1) / 2))` ATK (up to **`+3 ATK`**).
   - **Stability -> Health**: `+min(3, floor((stability + 1) / 2))` HP (up to **`+3 HP`**).
   - **Pitch -> Mana reduction**: When Pitch points `>= 3`, all main-faction cards costing `4+` mana cost **`-1 Mana`**.
   - **Courage / Expression -> Hero Power**: Every `3` points increase the 2-mana faction Hero Power effect by **`+1`**.
   - Combined ceiling on a main-faction `4+` cost card: **`+5 ATK / +5 HP / -1 Mana`**. Learners can toggle **Simulate Tier B / A / S** in the Card Hall at any time to preview full-grade stats.

### Wager economy, zero-wait AI-piloted matches, and printable A4 cards

- **Point consumption and soft pacing**: The **15-Point Stake Match** locks automatically when a player drops below `15` points, while the **Star-String Summon Altar** costs `50` points per draw (alongside 1 free card from the daily practice chest; duplicates convert into stardust points). Players at `0` points can still enter the **Card-Capture Match** (`±1 card`), where risking a favorite card pushes them to upgrade card stats through practice before wagering. Co-practicing with a classmate grants **`+10 points` to both learners** once both complete real timed practice on the same day.
- **Zero-wait AI-piloted opponents**: Online matches use an 8-card deck, up to 6 mana crystals, 4 board slots, and 4 switchable guitar board themes with plucked string audio (beginners owning only 1 card automatically get apprentice spirits filled in to reach 8 cards). Players challenge **classmates' saved 8-card decks** or **3 tiered AI faction mentors** (`胖哒·指弹守卫` 320 pts, `墨墨·古典琴师` 450 pts, `阿橘·摇滚队长` 580 pts), piloted in real time by the system AI so matches start immediately without waiting for two devices to be online at once.
- **Printable A4 double-sided tabletop cards**: The deck builder generates print-ready A4 sheets (`63x88mm`, 9 double-sided cards per page plus a 24-card / 8-beat offline tabletop rule sheet) so kids can play face-to-face away from screens.

---

## Mentor workbench features (`/#teacher`)

- **Priority to-do dashboard**: Top status cards track pending videos, due tasks, unpracticed students, unverified skills, and pending gifts, paired with a global student/piece search bar, unread student message selector, high/medium/low priority action queue, and live class activity feed.
- **Multi-student roster & second-level growth profiles**: Lists every student's active status, current piece, cumulative practice duration, and latest check-in date with one-click shortcuts to inspect details, assign tasks, or grade skills. Individual profiles show a 9-metric overview, second-accurate timer logs, task completion evidence checks (explicitly distinguishing student self-checks from verified playing), and full dual-review video history.
- **Batch task assignment & 4 remote micro-prescription templates**: Teachers can switch to batch mode, select an entire class or subgroup, and apply 4 built-in guitar micro-prescriptions in one click (`C->Am 60 BPM slow chord switch`, `Right-hand 53231323 steady arpeggio`, `30s horizontal remote video check-in`, `Strumming accent & palm muting`), tagging specific skills from 60+ fine-grained guitar techniques with target minutes, repetitions, and due dates.
- **AI-assisted `[M:SS]` video grading & 9-skill demo library**: Displays the student's clip and AI pre-review summary beside the grading form so the teacher does not scrub blindly. A single click inserts the current playback second (`[M:SS]`), complemented by 6 quick feedback tags (`节奏`, `音准`, `手型`, `表现力`, `完整性`, `很棒`) and a server-hosted reference video library covering 9 core skills shared with all bound students.
- **Evidence-first D-to-S skill rating & gift approval**: Aggregates the latest performance clip, AI diagnostic status, and practice logs as pending evidence while keeping all 62 skill grades (`D / C / B / A / S`) strictly under human teacher confirmation. Confirmed upgrades automatically award trophies, points, and Qinling card stat boosts, alongside an offline gift approval workflow (`pending -> approved -> offline delivery -> fulfilled`).
- **AI tutoring supervisor & bottleneck clustering**: Summarizes how many repetitive beginner questions the AI tutor handled, flags escalated questions, and clusters class-wide AI inquiries by technical topic (such as chord fretting) so the mentor can push a targeted micro-prescription to every affected student in one click or append human corrections to any AI reply.

---

## Comparison with existing approaches

| Dimension | Audio-only gamified apps<br />*(e.g., Yousician / Simply Guitar)* | Traditional live 1-on-1 video tutoring | **Lianjita (练吉他)**<br />*Pad tool + async AI + human mentor* |
| :--- | :--- | :--- | :--- |
| **Instrument & hardware** | Ordinary guitar + phone/tablet mic | Ordinary guitar + webcam/phone | **Ordinary guitar + Pad or desktop browser (`1366x1024` horizontal layout)** |
| **Daily between-lesson habit** | Streak reminders and scrolling note highway | Little structured support on the 6 days between calls | **4-node daily path, full-screen focus score, offline metronome, tuner, and peer co-practice** |
| **Posture & hand-shape check** | Blind to wrist angle, thumb placement, and finger collapse | Strong during the live call, absent between calls | **20-30s horizontal video check-in with AI timestamped pre-check + human mentor verification** |
| **Mid-week blocker Q&A** | Marks notes missed without diagnosing why a string buzzes | Must wait until the next scheduled lesson or group chat reply | **Instant AI guitar tutor + 7-chord real-audio fretboard, automatically synced to the mentor** |
| **Game loop vs real skill** | Score-chasing can reward sloppy fingering that triggers pitch hits | None | **200 Qinling battle cards gain permanent stats only from real practice and mentor D-to-S grades** |
| **Teacher student capacity** | No human teacher | Capped around 5 to 7 students/day; expensive and schedule-bound | **High: AI handles routine Q&A and pre-checks while batch micro-prescriptions scale one mentor** |
| **Long-term growth archive** | Level scores only | Scattered or expired chat videos | **Persistent text diagnostics, `[M:SS]` timestamps, teacher verdicts, and 62-node skill records** |

---

## Current scope and technical limits

1. **Static score reading rather than live scrolling note-highway grading**: The practice room focuses on high-resolution static staff/TAB reading (with full-screen Focus Score mode), an offline Web Audio metronome, a microphone pitch tuner, and timed sessions. It does not render a real-time scrolling note highway or per-note green/red hit bar while playing; pitch, rhythm, and posture diagnostics run asynchronously when a student uploads a 20-to-30-second video clip.
2. **7-day cloud video retention with permanent written reviews**: Uploaded practice video files are retained in cloud storage for 7 days by default to keep storage lightweight, while the written AI diagnostic, clickable `[M:SS]` timestamp notes, and human teacher comments remain permanently accessible in the student's archive.
3. **AI tutor finger-detail edge cases require human mentor oversight**: On occasional fine fingering prompts, the generative AI tutor (`qwen3.8-flash`) can misstate an individual string detail. Every student prompt is therefore paired with the deterministic 7-chord reference fretboard and automatically logged to the mentor's AI Supervision tab for human review and follow-up prescriptions.
4. **62-node curriculum tracking scope & personal score library**: Out of the 62 nodes in the guitar skill tree, 8 core nodes currently sync live tracking states while the remaining 54 nodes map upcoming curriculum stages. The score library manages active student pieces and user-uploaded scores rather than bundling a licensed commercial pop-song catalog.
5. **AI-piloted card matches & economic pacing**: Qinling Battle matches pit the player against classmates' saved 8-card lineups or 3 tiered AI faction mentors piloted in real time by the built-in AI (zero matchmaking wait, not synchronous two-device live PvP). Rather than imposing a hard daily match-count popup, play pacing is governed by the 15-point stake threshold (auto-locked under `15` points), card-capture risk, and the `50`-point summon cost.

---

## Tech stack

- **Frontend**: React 19, TypeScript, Vite 6, Web Audio API (offline low-latency metronome synthesis and microphone pitch detection), responsive Pad-first CSS (`1366x1024` horizontal tablet target + desktop support), and Progressive Web App (PWA) manifest/service worker support.
- **Backend & Database**: Node.js (`>= 22.5`) monolith HTTP API powered by the built-in `node:sqlite` single-file SQLite engine (zero external database server processes required), session authentication, media upload handling, and scheduled 7-day video retention cleanup.
- **AI Collaboration Layer**: Configurable online LLM / multimodal pipeline (`qwen3.8-flash` online guitar tutor + 5-step short-video diagnostic pre-review) with deterministic local fallback and mandatory mentor-side audit logging.

---

## Quick start

### Try the online demo

Open **[https://lianjita.com](https://lianjita.com)** in an iPad landscape browser (`1366x1024` recommended) or desktop browser. Visitors can register a student account directly from the landing page to try the daily practice route, tuner, metronome, fretboard trainer, and Qinling Battle deck builder.

> **Credential safety note**: Production mentor and internal test account passwords are never published in public documentation. For full multi-role testing (student + mentor workbench with pre-populated sample data), run the local development server below, which seeds local-only demo accounts automatically.

### Run locally (`Node.js >= 22.5`)

`node:sqlite` ships inside Node.js `22.5+`, so no external database installation is required:

```bash
git clone https://github.com/jiangweiken22-cmd/guitar-arena.git
cd guitar-arena

# Install locked dependencies
npm ci

# Start Vite frontend (:9000) and Node.js node:sqlite API (:8789) concurrently
npm run dev
```

- **Frontend dev server**: `http://localhost:9000` (proxies `/api` requests to `:8789`; in local development mode, quick-login seed demo accounts for both student and mentor roles are available automatically).
- **Backend API server**: `http://localhost:8789` (initializes the local `node:sqlite` database file and idempotent seed data on startup).

### Verification commands & production deployment

```bash
npm run check   # TypeScript type-checking across client and server
npm test        # Automated unit and API contract verification
npm run build   # Production Vite client + PWA build
npm start       # Production Node.js monolith serving static PWA + SQLite API on :8789
```

For production deployment on a single Linux host or container:
1. Run `npm ci && npm run build` on **Node.js `>= 22.5`**.
2. Configure production environment variables (a high-entropy `SESSION_SECRET`, persistent `SQLITE_DB_PATH` and `UPLOAD_DIR` outside transient build directories, `NODE_ENV=production` to disable local dev quick-login seeds, and optional AI model API credentials for live tutor/video pre-checks).
3. Run `npm start` (port `8789`) under `systemd`, PM2, or Docker behind an HTTPS reverse proxy (Nginx or Caddy) with client upload size limits enabled for 20-to-30-second MP4/MOV/WebM clips.

---

## Frequently Asked Questions

### What is Lianjita, and how does it differ from Yousician or Simply Guitar?

Lianjita is an open-source, Pad-first guitar practice companion and remote teaching workbench built for ordinary acoustic guitars and horizontal iPads (`1366x1024`) or desktop browsers, with zero proprietary smart-guitar hardware required. Audio-only gamified apps like Yousician and Simply Guitar score pitch hits against a scrolling highway, which cannot spot collapsed fingers, bent wrists, or muted strings. Lianjita pairs a 4-node daily practice route, offline Web Audio metronome, microphone tuner, and Focus Score reader with 20-to-30-second horizontal video check-ins. An AI pipeline pre-screens posture and timing with clickable `[M:SS]` timestamps, and a human guitar mentor confirms skill grades and sends targeted micro-prescriptions.

### How does the Qinling Battle card game motivate kids to practice guitar every day?

Qinling Battle ties all 200 3D spirit cards across 6 guitar factions directly to 9 real guitar techniques and mentor D-to-S grades, with zero pay-to-win mechanics. Cards gain permanent strength only through timed practice, attribute points, and human teacher skill ratings: up to `+2/+2` from a teacher S grade and up to `+5/+5/-1 Mana` on high-cost main-faction cards. Matches run against classmates' saved 8-card decks or 3 AI faction mentors with zero matchmaking wait. Because the 15-Point Stake Match locks below 15 points, card-capture matches wager cards, and card summons cost 50 points, losses immediately send players back to the guitar to earn points and upgrade their deck.

### How does Lianjita help one guitar teacher guide more remote students without live 1-on-1 scheduling?

Traditional 1-on-1 guitar teaching caps a teacher at roughly 5 to 7 students per day, mostly crammed into weekends. Lianjita shifts mid-week coaching into an asynchronous workflow. When a student hits a buzzing chord mid-week, the built-in AI guitar tutor and 7-chord real-audio fretboard answer routine questions right away while logging every thread to the mentor's AI Supervision tab. On the Mentor Desk (`/#teacher`), 5 KPI cards prioritize pending clips, unverified skills, and missed practice days. Mentors insert exact `[M:SS]` comments alongside AI pre-check notes, cluster class-wide bottlenecks automatically, and push 4 built-in remote micro-prescription templates to affected students in one click.

### Can I try Lianjita online right now, and how do I self-host it locally?

Yes. Visit the live demo at `https://lianjita.com` in a landscape iPad (`1366x1024` recommended) or desktop browser and register a student account on the landing page to test the daily practice path, tuner, metronome, fretboard trainer, and Qinling Battle deck builder. To explore both student and mentor workbenches with pre-seeded sample data, clone the MIT-licensed repository and run `npm ci && npm run dev` on Node.js 22.5 or newer. Because the backend uses Node's built-in `node:sqlite`, no separate database installation is needed. Local mode serves the frontend on port 9000 and the SQLite API on port 8789, with single-node production deployment via `npm run build && npm start`.

### What are Lianjita's current technical limits for scores, video storage, and card matches?

Lianjita's practice room focuses on high-resolution static staff and six-line TAB sheets, Focus Score full-screen mode, an offline metronome, and a microphone tuner; it does not render a live scrolling note highway while playing. Pitch, rhythm, and hand-shape diagnostics run asynchronously on uploaded 20-to-30-second horizontal videos. Cloud video files are kept for 7 days by default to limit storage costs, while written AI diagnostics, `[M:SS]` timestamp notes, human teacher verdicts, and skill records remain permanently. Out of 62 curriculum nodes in the skill tree, 8 core nodes currently sync live grading states. Qinling Battle matches run against AI-piloted decks with zero wait time, and decks also export as printable A4 tabletop cards.

---

## Documentation, contributing, security, and license

- **简体中文文档**: [README.zh-CN.md](./README.zh-CN.md)
- **Online Video Player (GitHub Pages)**: [docs/showcase/index.html](./docs/showcase/index.html) ([live page](https://jiangweiken22-cmd.github.io/guitar-arena/))
- **Release & Project Summary**: [docs/GITHUB_PROJECT_INTRO.md](./docs/GITHUB_PROJECT_INTRO.md)
- **Contributing Guide**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Security Policy**: [SECURITY.md](./SECURITY.md)
- **License**: Released under the [MIT License](./LICENSE).
