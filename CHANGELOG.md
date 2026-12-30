# Changelog

Newest first. Written for people who use TeddyGator, not for the commit log.

## 0.17.1 – 2026-12-30

### Fixed
- **Long audiobooks no longer need their size in memory several times over:** files go to TeddyCloud piece by piece. With a file of 300 MB the peak fell from about 635 MB to about 60 MB, which matters on small machines and with a memory limit for the container.

## Plugin for TeddyCloud 1.0.0 – 2026-12-30

### Added
- **TeddyGator in the menu of TeddyCloud:** a small plugin opens TeddyGator from there. It asks for the address once, looks whether TeddyGator answers, and says so if not. Download and instructions are in `teddycloud-plugin`, also for a TeddyCloud in Docker that has no folder for plugins yet. It works with 0.17.0 and later.

## 0.17.0 – 2026-12-30

### Security
- **A prepared backup file can no longer delete anything:** restoring a backup whose entries carried made-up ids or paths could empty folders next to the data folder, and remove files in TeddyCloud that belong to somebody else. A backup is now checked from top to bottom and refused as a whole if anything in it does not look like TeddyGator wrote it. Backups made with 0.16 restore as before.
- **A source cannot write files where it wants:** the file ending Audiobookshelf reports became part of a file name unchecked, so a hostile or faked Audiobookshelf could place a file anywhere TeddyGator may write. The ending is now a few letters and digits, or ignored.
- **Websites elsewhere cannot reach TeddyGator through your browser:** without a password, a page on the internet could let its own name point to TeddyGator in your home network and then do everything you can do. TeddyGator now only answers to addresses (`192.168.1.10`), names of the home network (`nas`, `teddygator.local`, `box.fritz.box`, `.lan`, `.home.arpa` and the like) and names you list. **If you open TeddyGator under an own domain behind a reverse proxy and have no password set, you now see a page that says so.** Either set a password, or set `ALLOWED_HOSTS=your.domain` (or `PUBLIC_URL`). With a password nothing changes. TeddyCloud's way to live content and the health check answer under any name.
- **The address of a webhook or ntfy topic is no longer shown to everybody in the network:** it is the key to it. The pages show only where it leads.
- **Signing in:** a device that guesses passwords now locks out only itself for a minute, not everybody. Behind a reverse proxy the sender it passes on is counted. Nothing longer than a short line is read before the password is checked, so nobody can fill the memory that way.
- Audio from Audiobookshelf, Navidrome and the ARD is read with the same protection as own recordings: a playlist dressed up as an audiobook cannot make ffmpeg open other files or addresses.

### Added
- **Setting up tells you what is wrong:** a wrong address, a key that is refused, a user who may not download and "something else lives at this address" are now different messages, for TeddyCloud, Audiobookshelf and Navidrome, each with what to do next. Details of Audiobookshelf and Navidrome are tried before they are saved, so a typo no longer shows up later as an empty tab.
- **Hint for chips that stay unknown:** when a chip is still not recognised after a few seconds, the page names the TeddyCloud setting that is usually behind it ("Dump rUID/auth").
- **Version on the page:** the settings page and the help page show which version is running, and `/api/health` tells it too. The help page links to the source code and the licence.
- **Log lines for refused requests:** `docker logs` now shows which service refused what, at most once a minute for each kind.
- **Instructions:** `docs/DEPLOY.md` now leads through the first visit, addresses with Docker, a complete proxy example, updating, a forgotten password and a table of what to check when something does not work.

### Changed
- **README:** says more personally why TeddyGator exists, how your libraries are connected and why own recordings are polished.
- **ARD Sounds:** the ARD Audiothek has a new name, and the pages use it. New installations start with it switched off, and the settings say what its programmes may be used for. If you used TeddyGator before, it stays as it was.
- **Trademarks:** the README and the help page say that Toniebox and Tonies are trademarks of their maker.
- **Covers take less room:** a cover is kept in three sizes instead of one for every screen width, and only the 1000 latest additions of each source are fetched ahead. Everything else is fetched when somebody opens it.
- **Station directory:** the search for radio stations says who is asking and spreads its questions over the servers of the directory, as its operators ask for.
- **Built from pinned parts:** the base image and the build steps are fixed to exact versions. The image now carries the licence texts of DeepFilterNet, and the README names the licences of everything in it.
- **Instructions name the new image:** the commands in `docs/DEPLOY.md` and the README use the tag `0.17`, so copying them gives you this version.

### Fixed
- **A chip that looks blank but already plays something is asked about first.** TeddyCloud can keep a sound file right in a chip's folder without naming it in the chip's entry. Such a chip was filled without a question. Now it is shown as used and waits for your yes.
- **Undo survives a lost answer and a restart.** What was on a chip is noted before writing. If TeddyCloud is busy, the answer gets lost and it writes later after all, even while the chip still shows the old story, the round notices that and offers undo instead of forgetting what the chip played. The page of a chip offers undo for the last change as long as the chip still carries it, also the next day or on another device.
- **Older files of a story that follows a programme are not removed by mistake:** if TeddyCloud lists no chips at all for a moment, nothing is deleted, and an answer without the list counts as an error.
- Restoring a backup that was made while a story was being prepared no longer removes the finished file of that story later.
- While non-stop content is switched off for chips, undo, restore and "play what the label says" no longer put it back on a chip.
- **Episode order follows the number of the series in Audiobookshelf.** "Feuermond" as number 125 of its series was sorted by the alphabet and got no episode number, because only the title was read. The title still counts when the library gives no number.
- The length check of a finished story reads only the end of the file instead of loading all of it into memory, which could end in a timeout or a killed container with long stories on small machines.
- With many figures the chip pages and the round that fills chips no longer ask TeddyCloud about every single figure on every look, and the folders are read again only after TeddyGator changed something in them.
- One chip whose entry in TeddyCloud cannot be read no longer makes the whole chip page fail. It is shown and treated like a bought figure.
- A sound source that sends a part without telling the whole length is passed on as a part, not as if it were the whole file.
- **Uploads that break off:** a recording whose connection is lost is given up after 30 seconds of silence and leaves no half file behind. Before, the page could wait for two minutes, and a cut-off file could pass as a whole one.
- **Very long or broken sound files:** a file of more than 24 hours is refused right away instead of filling the memory, and files are looked at one at a time.
- **Short tracks:** a track of less than a second no longer blocks changes to title and order of the others.
- **Leftover files:** polishing that fails halfway, and a picture taken out of a refused file, no longer stay in the data folder.
- **Pictures with umlauts:** pictures of figures in TeddyCloud folders with umlauts, brackets or other characters are shown.
- **Language "like the device":** names written for the box ("Folge 3" or "Episode 3") now follow the language you actually see, not always German.
- **TeddyCloud switched off:** the page appears within a few seconds and says so, instead of staying empty for ten seconds at every load.
- **Data folder without rights:** TeddyGator says in one sentence which folder it cannot write and which command helps, instead of a stack trace.
- **Demo:** `/place?chip=empty` places the kind of chip that was asked for from the first call on.

## 0.16.1 – 2026-12-29

### Fixed
- **Covers no longer load slowly:** every page asked Audiobookshelf or Navidrome for every picture again. When one of them was slow, grey tiles stayed for many seconds, and some pictures never came. TeddyGator now keeps small copies in its data folder (`covers`) and shows them at once. It fetches the covers of everything you can add ahead of time, a few at a time. The first round after the update can take a while with a large library.
- Since 0.15.1 the browser asked for every picture on every page whether it had changed, and showed nothing until the answer came. Now it shows the picture it has and checks in the background. A changed cover can therefore appear a few minutes later.

## 0.16.0 – 2026-12-28

### Added
- **Messages:** if a programme cannot be updated for more than a day, or a chip does not get its new episodes, TeddyGator writes to you. Through Home Assistant, ntfy or an address of your own. Once for each problem, several problems in one message, and nothing when all is well again. Setting it up sends a test, and it is only saved if that got through. Off until you switch it on.

### Fixed
- **Printing labels on the iPhone:** a tap on "Print" did nothing. The button waited for all pictures of the page, and Safari never loads those further down in the list. On top of that Safari shrinks a printed page, so a 40 mm circle would have come out at 35 mm. On iPhone and iPad TeddyGator now makes a PDF in the right size, which is printed with Share and Print. Computers print as before.
- On a tablet the page could be pushed sideways, because the button with the box name was too wide for the header.

## 0.15.1 – 2026-12-28

### Fixed
- **Changed covers arrive everywhere:** TeddyCloud holds a copy of every cover, and it stayed as it was on the day the content was added. Every half hour TeddyGator now compares it with Audiobookshelf, Navidrome or your own picture and replaces it. The sound is not converted again and chips need nothing.
- The browser showed an old cover for up to a day. Now it asks each time whether there is a new one.

## 0.15.0 – 2026-12-28

### Added
- **Listening:** everything on the shelf, on a chip and from bought figures can be played in the browser, exactly the file the box plays. A bought figure can be heard as soon as TeddyCloud has its content.
- **Listening before adding:** audiobooks, episodes of a programme, songs of an album and songs for the mixtape have a play button.
- **One player at the bottom** goes on while you look around: pause, position, list of titles, next and previous. The lock screen and headphones control it too. Phones that cannot play TeddyCloud's format get it converted while it plays.

### Fixed
- Chips hidden in TeddyCloud are hidden here as well.
- A very long title without spaces no longer makes the page wider than the phone.

## 0.14.3 – 2026-12-27

### Fixed
- **Quick while a box is loading:** TeddyCloud then takes up to half a minute to list its chips. Every page waited for that, and in the end TeddyGator claimed there was no TeddyCloud at this address. Now the pages show what was known last, ask only once at a time and catch up in the background. A late answer is called late, not gone.
- **The gator blinks with its eyes again:** the lids and the ring around the chip were drawn next to where they belong.

## 0.14.2 – 2026-12-27

### Added
- **A shelf for each kind:** what belongs to no series now stands under single audiobooks, music, mixtape, your files or non-stop, instead of all together. Label printing is sorted the same way.

### Changed
- What stands on the shelf or plays on a chip is now called "content" everywhere, not "story". It can just as well be an album, a mixtape or a programme. "Story" is only used where it is one: inside an audiobook and for random stories.
- The page of a programme or of your own file no longer counts "stories" either.

## 0.14.1 – 2026-12-27

### Changed
- **Everything you can add is named after what it is, not after the service it comes from:** audiobooks, programmes, music, mixtape, your files and non-stop. Before, "Audiobookshelf" stood next to "Music" and "Live".
- Audiobooks come first. The service is named in small print on each page.
- What was called "live" is now called "non-stop", because random stories and shuffled music are not live.

## 0.14.0 – 2026-12-27

### Added
- **Music by artist:** the music page now starts with the albums added last and a list of all artists from A to Z. An artist shows only albums, each with its year. "All albums" lists the whole collection.
- **Sorting:** albums by year, newest or oldest first, or by title.
- **An album shows its songs** before it goes on the shelf. "Only some songs" takes them over to the mixtape.
- **Chips are shown before anything is made:** choosing several audiobooks shows chip by chip what will be on it, and what a chip that is not full yet waits for. "Do not wait" makes it at once.

### Changed
- **Mixtape is a page of its own.** It searches songs only, everywhere, by title or by artist. Songs are put in order by dragging, with buttons or with the arrow keys.
- **The search on the music page finds artists and albums, never songs.**
- **Several audiobooks:** instead of asking for "episodes per chip", TeddyGator looks at how long they are. Long ones get a chip each, short ones share a chip of about an hour. It can still be split differently.
- Playlists from Navidrome are no longer offered for the shelf, only for live content. A mixtape does the same job.
- What Audiobookshelf offers is called audiobook, not episode, because one audiobook often holds several episodes.
- The button on the shelf now says “Add content” (“Inhalte dazuholen”) instead of “Add a story”, because music and radio live there too. The search field and the empty shelf follow.

## 0.13.0 – 2026-12-27

### Added
- **Live content:** radio stations from the open directory radio-browser.info or by address, playlists and albums that go on and on, and random stories from a series or programme. A random story always plays to its end, none repeats before all had their turn, and new episodes join by themselves. Everything can be heard in the browser.
- **Not on chips yet:** the button is greyed out and says why. TeddyCloud 0.7.1 crashes when a live chip is taken off and put back (issue 606). `LIVE_CHIPS=1` switches it on once that is fixed.
- **Help:** what the ears of the box do, what to try when a chip does not play, how to bring the box into another Wi-Fi, and links to the guides of tonies and TeddyCloud.

### Changed
- Requests to outside services no longer carry the name TeddyGator.

### Fixed
- After writing a chip, the name no longer touches the picture.

## 0.12.0 – 2026-12-27

### Added
- **Your own recordings:** upload MP3s and other sound files under "Your own". Set start and end on the waveform, shorten long pauses, change the order, add a picture.
- **Polishing:** five ways to sound, from "Reading chair" to "Unchanged". Noise is removed with DeepFilterNet, everything becomes equally loud, and "Before" and "After" play up to 20 seconds to compare. The original is always kept.
- **How the box loads new content:** right after a chip was overwritten, and on the page of every chip, three steps tell how to make the box ask for it. A chip alone is not enough, the box keeps what it has loaded once.

## 0.11.0 – 2026-12-27

### Added
- **Backup:** shelf, settings and the history of the chips in one file, to move to another server. Keys and passwords are left out. A backup is only restored to an empty shelf.

## 0.10.0 – 2026-12-27

### Added
- **Stop preparing:** every preparation can be given up. The chip keeps what it plays, and a story with the latest episodes goes back to it. It does not start again by itself until there is another new episode or you ask for it.

## 0.9.2 – 2026-12-27

### Changed
- **Another choice takes effect at once:** the list shows the new episodes immediately, and a conversion that is no longer wanted is given up. Going back to what is on the chip needs no new conversion at all.

## 0.9.1 – 2026-12-27

### Changed
- **Number of episodes and rhythm are chosen in one place,** because only both together decide whether something gets lost. The suggestion sets both with one tap, and next to it is a second way that also keeps every episode, for example the whole week on one chip.

### Fixed
- Changes made while the story is being prepared follow right after it, not up to half an hour later.

## 0.9.0 – 2026-12-27

### Added
- **A suggestion for every programme:** from the dates and lengths of its recent episodes TeddyGator tells how often it appears, whether the chosen rhythm would miss episodes, and what fits. It is worked out again with every look.
- **When updating fails:** the shelf and the page of the story say what is wrong, since when, and when it is tried again. The chip keeps its previous episodes meanwhile.

### Fixed
- A failed conversion of new episodes is tried again by itself, first after half an hour, later less often.
- Changing the number of episodes while the story is being prepared is no longer lost.

## 0.8.0 – 2026-12-27

### Added
- **When new episodes go on the chip:** at once, daily at 4 in the morning, weekly on a day you choose, or only when you tap. The page of the story shows when it was last checked, when the next swap is due, and from which day each episode is.

## 0.7.0 – 2026-12-27

### Added
- **Labels for everything:** stories, files that were in TeddyCloud before, and bought figures. A whole shelf can be chosen at once.

### Fixed
- An audio file that never passed the checks because TeddyCloud failed is no longer offered on the shelf, and it is removed later.
- Emptying and filling from the chip page only ever touch the chip shown there, even when another one is placed meanwhile.
- Undo only takes back the latest change of a chip, and gives a rolling story its current episode instead of a file that is gone.
- Repairing a chip can be undone, and emptying still offers undo when the answer of TeddyCloud got lost.
- A story removed just as its preparation began no longer comes back.

## 0.6.0 – 2026-12-27

### Added
- **Stickers for cards:** besides round labels there is now a sheet for cards of credit card size, 84 × 52 mm, five cards per A4 page, cover and name in front and the titles on the back.
- **Everything in one place:** the first page now also shows what was in TeddyCloud before, sorted by series, and what bought figures have loaded. Search and filter cover all of it. Files of your own can go on a chip from there; what a bought figure plays stays with that figure.

## 0.5.0 – 2026-12-27

### Added
- **Which chip is this?** The chip page shows the chip placed last, when that was and what is on it, and follows along when another one is placed. TeddyCloud does not say when a chip is taken off, so TeddyGator does not claim it is still there. From there a finished story can be put on exactly this chip.
- **Empty a chip:** there and on the page of every chip of your own. The story stays saved, and right afterwards it can be undone. Bought figures, and chips that are not proven blank, cannot be emptied.
- **Order:** the list of episodes can be sorted by the oldest or the latest. When several episodes share a chip, you choose which one plays first, also later on. A chip that follows a programme is then prepared again; other chips keep their order.

### Changed
- While a story is being prepared, its page says how it gets onto a chip afterwards.

## 0.4.0 – 2026-12-27

### Added
- **ARD Audiothek:** browse the programmes for children or search everything German public radio offers. A chip can always play the latest episode, or the last few together. When a new one comes out, TeddyGator prepares it, and the chips that play the old one move along. The older file goes an hour later, and only if no chip uses it. Following only new episodes and picking single ones works too. No account needed, and it can be switched off.
- **Navidrome:** put an album or a playlist on a chip. The files are copied, so the box needs no Wi-Fi once it has loaded them. Asking for a playlist again brings its present songs.
- **Mixtape:** collect single songs from all albums, sort them and give the tape a name. The draft stays in the browser until it is on the shelf.
- When the length a source announces is only a rough value, TeddyGator measures the downloaded file, so the check after converting stays strict. Many short songs may lose up to 0.12 seconds each, which is what converting costs.

### Fixed
- Downloads that arrive in pieces could stop for good although the file was complete, and the story stayed at "Fetching". This affected Audiobookshelf as well.
- One source that does not answer no longer keeps the others from being checked for new episodes.

## 0.3.0 – 2026-12-27

Findings of a second independent review, and of reading how TeddyCloud recognises chips.

### Security
- Chips are written only when TeddyCloud has proof of a blank chip. Before, a bought figure whose token TeddyCloud had never stored looked like an ordinary used chip and could have been overwritten after a confirmation, and a brand-new figure looked empty for a moment. TeddyGator now waits until TeddyCloud knows the chip and says so.

### Fixed
- With several libraries and no choice yet, followed series no longer pick up episodes from any of them.
- A series can be dropped while one of its stories is being prepared. Before, that story got stuck.
- When a long file is cut into chapters, gaps between the chapter marks are kept. Before, that audio was missing without a word.
- After "Cancel" nothing is written any more, not even to a chip placed at the same moment.
- Starting an incomplete group while new episodes arrive no longer puts an episode on the shelf twice.
- A search in the chip collection no longer keeps hiding chips after switching to another tab.
- Own chips without an entry in the title list are no longer called bought.
- Several episodes on one chip that do not follow each other are listed one by one, for example "01, 03".

## 0.2.0 – 2026-12-27

### Added
- Choose which Audiobookshelf libraries TeddyGator may see, so thrillers for grown-ups stay out of the children's shelf. With several libraries it asks before showing anything. The choice can be changed while browsing and in the settings, and it also applies to searching and to followed series.
- A library switched on later does not flood followed series: what already lies there counts as known, only later arrivals are picked up.
- The chip collection can be searched by name, episode and title, and narrowed down by series, wrong label, missing content and duplicates. The selection survives a look at a single chip.

### Changed
- A new Audiobookshelf address asks for the libraries again.
- Own chips without content now say so.

## 0.1.0 – 2026-12-27

First version that covers the way from a story to a labelled chip.

### Added
- Shelf with single audiobooks and followed series from Audiobookshelf. New episodes join by themselves, one or several per chip. An incomplete group waits for its next episode or can be created anyway.
- Series without series data in Audiobookshelf work too: a search such as a name is enough to follow them.
- Every episode shows its stories instead of its chapters, and each story can be left out.
- Preparing with a check at the end: if more than a second of audio or a chapter is missing, the file is not released.
- Filling chips in a row. Empty chips are filled at once, used chips only after a confirmation for exactly that chip, bought figures never. The last chip can be undone.
- Chip collection with a repair for chips whose name and content do not match.
- Label sheet for A4 with round 40 mm labels, front and back.
- Boxes and their names come from TeddyCloud. A new box is announced once.
- German and English, dark and light, optional password.

- Settings list all followed series, with a switch and a button to stop following.
- "The chip is already there" for a chip that has been lying on the box all along.

### Fixed before the first use, after an independent review
- Undo could have written a chip that turned out to be a bought figure in the meantime. Now the last step before every write checks this, whatever led to it.
- Stories you left out stayed out only until the next episode joined the group. The choice now survives.
- Stories taken off the shelf came back with the next look for new episodes.
- A chip placed too early or lying there from the start was ignored without a word.
- If an audiobook changed in Audiobookshelf after it was put on the shelf, old chapter numbers could have picked the wrong audio. TeddyGator now stops and shows the new list.
- Bought figures that were never played are no longer listed as empty chips.
- A second device can no longer take over while chips are being filled.
- Long books on small machines no longer stop after five minutes of converting.
- Labels count titles that do not fit instead of cutting them off.

### Known gaps
- TeddyCloud does not tell whether a box has downloaded a story, so there is no travel check yet.
- Labels are 40 mm only.
