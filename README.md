# TeddyGator

**The hardest part of making your own Tonie should be cutting out the picture.**

## Why

TeddyCloud is brilliant. What it makes possible with a Toniebox is unmatched, and TeddyGator would be nothing without it.

But I came to it from the Toniebox itself, where a child puts a figure on the box and the story begins. Nothing to learn, nothing to explain. Making a Tonie of my own was a different matter: I had a runbook, and I had to work through it every single time. Often that was enough to put me off, and the new Tonie never got made.

At some point I thought: the crafting should be the most work. Not the converting, not the assigning, not the checking whether it all worked. So I built TeddyGator, together with Claude Code. Pick a story, place a chip on the box, done. What is left is the label: print it, find the scissors, cut it out.

## What it is

A friendly helper for people who run their own [TeddyCloud](https://github.com/toniebox-reverse-engineering/teddycloud). It takes audiobooks from your [Audiobookshelf](https://www.audiobookshelf.org), music from your [Navidrome](https://www.navidrome.org) and programmes from ARD Sounds, the former ARD Audiothek (German public radio), prepares them, puts them on chips and prints the labels. Everything runs at home, and you do not have to sign up anywhere.

TeddyGator is an independent project. It is not connected to TeddyCloud, Audiobookshelf, Navidrome, the ARD or tonies, the maker of the Toniebox. Toniebox and Tonies are trademarks of their maker.

ARD Sounds is off until you switch it on in the settings. Its programmes belong to the broadcasters and their authors, so use them only at home and do not pass them on.

| | |
|---|---|
| ![The shelf with all content](docs/images/shelf.png) | ![All chips and what they play](docs/images/chip.png) |
| ![Labels to print](docs/images/labels.png) | ![Finding music](docs/images/music.png) |

Pictures from the demo. All stories and covers are invented.

## What it does

If you already run Audiobookshelf or Navidrome, your stories and your music are all there. They just need a way onto the box. Enter the address and your credentials once on the settings page, and TeddyGator shows you what you have. From then on it takes a few clicks to decide what goes on a Tonie. The ARD Audiothek works without any credentials, and your own files are simply uploaded.

- **Audiobooks:** pick a single audiobook or follow a whole series. New episodes appear on the shelf by themselves, one or several per chip, suggested by how long they are.
- **Programmes:** radio shows and podcasts on a chip that always plays the latest episode. It changes by itself when a new one comes out.
- **Music:** albums by artist, year or title, or a mixtape of single songs in your own order.
- **Your files:** upload your own recordings and MP3s, cut them and let them be polished. See [Your own recordings](#your-own-recordings).
- **Choose what goes on:** chapters are grouped into stories, and every story can be left out.
- **Prepare:** TeddyCloud converts the audio. TeddyGator then compares the length and only releases a file if nothing is missing.
- **Fill chips:** place a chip on the box, done. An empty chip is filled at once, a used one only after you confirm it, a bought figure never. The last step can be undone.
- **Listen first:** play what is on the shelf, on a chip or still at its source, in a small player that goes on while you look around.
- **Look after chips:** see what every chip plays, repair chips whose name and content do not match, and read right there how the box is told to load new content.
- **Covers stay current:** change a cover in Audiobookshelf or Navidrome and it reaches TeddyCloud and the chips within half an hour, without converting the sound again.
- **Everything in one place:** the shelf also shows files that were in TeddyCloud before and what bought figures have loaded.
- **Messages:** if updating fails for more than a day, you hear about it through Home Assistant, [ntfy](https://ntfy.sh) or your own webhook. Optional.
- **Print labels:** round, 40 mm, or 84 × 52 mm for cards of credit card size, cover in front and titles on the back, on plain A4. For everything on the shelf, also a whole shelf at once.
- German and English, dark and light, made for the phone first.

Non-stop content (internet radio, shuffled music, random stories) can be set up and listened to in the browser. Putting it on chips is switched off, because TeddyCloud 0.7.1 crashes when such a chip is taken off and put back ([issue 606](https://github.com/toniebox-reverse-engineering/teddycloud/issues/606)). See `LIVE_CHIPS` in `docs/DEPLOY.md`.

Not built yet: checking whether a box has already downloaded a story, cover cleaning.

## Your own recordings

My kids have a Tonie that relatives made for them. Everyone read a story, each with the voice recorder on their own phone. It is a lovely present, and it was almost impossible to listen to. One voice was close to the microphone with every P and B popping, the next one far away, and all of it much too quiet. With the volume limit of the box on top, you could hardly hear it. It was no good for falling asleep either: ASMR one moment, drill instructor the next.

I did not want to ask anyone to record it again, or to explain microphones to the family. People should just read into their phones, and TeddyGator does the rest: it takes out the noise and brings every recording to the same loudness, about that of a bought story. That is what the kids are used to, and their parents too.

![A recording is cut and polished](docs/images/recordings.png)

1. **Upload:** one or many files from your phone or computer, MP3 and all common formats.
2. **Mix:** set start and end, put the parts in order, shorten long pauses, add a picture.
3. **Master:** choose one of five ways to sound. No mixing desk, no audio knowledge needed.

| | |
|---|---|
| **Reading chair** | no noise, a warm and calm voice |
| **Old tape** | strong noise removal, for old and dull recordings |
| **Told outdoors** | wind and birds stay, just quieter |
| **Only equally loud** | for music and finished stories |
| **Unchanged** | exactly as the file is |

"Before" and "After" let you compare before you decide. Except for "Unchanged", everything ends up at the same loudness. The noise is removed by [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) on your own server. No recording leaves your home, and the original is always kept.

For music there is the **mixtape**: single songs from different albums, in your own order, on one chip.

## Try it without a box

You need [Bun](https://bun.sh) 1.3 and ffmpeg for this.

```bash
bun install
bun run demo
```

Open `http://<your computer>:8099`. All stories are invented. To place a chip in the demo, open `http://<your computer>:8100/place?chip=empty` (or `used`, `bought`).

## Run it

```bash
docker run -d --name teddygator --restart unless-stopped -e TZ=Europe/Berlin \
  -p 8099:8099 -v teddygator-data:/data ghcr.io/datenbursche/teddygator:0.17
```

Then open `http://<server>:8099` and enter the address of your TeddyCloud. If TeddyCloud runs in Docker on the same machine, do not use `localhost` for it, but the address of the machine in your network. Setting up, proxy, updates, a forgotten password and what to do when something does not work are in [docs/DEPLOY.md](docs/DEPLOY.md).

### In the menu of TeddyCloud

A small plugin adds TeddyGator to the menu of TeddyCloud, so one click there opens it. Download [teddygator.zip](teddycloud-plugin/teddygator.zip) and follow the [three steps](teddycloud-plugin/README.md).

## How it is built

Bun and TypeScript, SQLite for its own data, Preact for the pages. One process, no build step.

| Path | Content |
|---|---|
| `src/server/teddycloud.ts`, `audiobookshelf.ts`, `navidrome.ts`, `ard.ts` | the services it talks to |
| `src/server/library.ts` | series, preparing, checking |
| `src/server/mapping.ts` | rules for filling chips |
| `src/server/stories.ts` | turns chapters into stories |
| `src/server/covers.ts` | small copies of the covers, so that pages do not wait for a slow source |
| `src/server/uploads.ts`, `sound.ts` | own recordings, and how they are cut and polished |
| `src/server/notify.ts` | messages when updating keeps failing |
| `src/web/paper.ts` | the sheets as a PDF, for iPhone and iPad |
| `src/web/` | pages, texts in `locales/` |
| `tests/` | tests, invented services, demo |
| `DESIGN.md` | colours, fonts and rules of the look |

```bash
bun test
bun run typecheck
```

`src/web/tokens.css` holds the colours and sizes from `DESIGN.md`. It is kept in step by hand, so change both together. A new language is one more file in `src/web/locales/` and one line in `src/web/i18n.ts`.

## Licence

Copyright (C) 2026 datenbursche. TeddyGator is free software under the [AGPL-3.0](LICENSE) and comes without any warranty. The source is at <https://github.com/datenbursche/teddygator>, and the help page of every running copy links to it.

The fonts Baloo 2 and Hanken Grotesk are under the SIL Open Font License, their licence texts are in `assets/fonts/`.

The Docker image also contains two programs that TeddyGator starts but that are not part of it: [ffmpeg](https://ffmpeg.org) as packaged by Debian (GPL-2.0-or-later, source in the Debian archive) and `deep-filter` from [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) 0.5.6 by Hendrik Schröter (MIT or Apache-2.0, both texts are in `assets/licenses/`).
