# Running TeddyGator

## You need

- TeddyCloud 0.7 or newer, with at least one box connected.
- In TeddyCloud the setting "Dump rUID/auth" must be on. It stores the token of a chip, and without it TeddyGator cannot tell blank chips from bought figures and writes none. It is on by default, so you only have to look if somebody switched it off: in the settings of TeddyCloud set the level to "Expert", then you find it among the cloud settings. Its technical name is `cloud.dumpRuidAuthContentJson`.
- At least one source:
  - Audiobookshelf and an API key of a user who may read and download the libraries
  - Navidrome and a normal user account, best one of its own without admin rights
  - ARD Sounds (the former ARD Audiothek), which needs nothing but access to the internet. It is off until you switch it on in the settings
- Docker, or Bun 1.3 and ffmpeg. For the best noise removal also `deep-filter` 0.5.6 from [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6) in the path. The image brings it along, and without it ffmpeg does the work alone.

## Start

```bash
docker run -d --name teddygator --restart unless-stopped -e TZ=Europe/Berlin \
  -p 8099:8099 -v teddygator-data:/data ghcr.io/datenbursche/teddygator:0.17
```

`TZ` is your time zone. It decides at which hour of the day series are looked after.

The image is there for PCs (amd64) and ARM computers (arm64). To build it yourself: `docker build -t teddygator .`, then use `teddygator` as its name.

If you mount a folder instead of a volume, user `99`, group `100` must be able to write to it: `chown -R 99:100 <folder>`. If they cannot, TeddyGator stops right after the start and says so in `docker logs teddygator`.

Without Docker: `bun install`, then `DATA_DIR=./data bun start`.

## First visit

Open `http://<server>:8099`, with `<server>` being the name or address of the machine TeddyGator runs on.

1. Enter the address of your TeddyCloud. That is the address you open TeddyCloud with in your browser, starting with `http://`, for example `http://192.168.178.20`. Use its plain web address, not the one the boxes connect to.
2. Choose your box.
3. On the settings page, enter the address and key of Audiobookshelf and the account of Navidrome. Both are tried before they are saved. If Audiobookshelf has several libraries, TeddyGator asks which ones it may show.

### Addresses when everything runs in Docker

Inside a container, `localhost` and `127.0.0.1` are the container itself. If TeddyCloud, Audiobookshelf or Navidrome run on the same machine as TeddyGator, `http://localhost:…` therefore does not reach them. Use the address of the machine in your network instead, such as `http://192.168.178.20:13378`, with the port that is published on the machine.

If the containers share a Docker network of their own, the container name works as well, with the port inside the container: `http://audiobookshelf:80`.

Use `http://` for services in your own network. `https://` only works with a certificate that is trusted in general. A self-made one is refused, and TeddyGator then says that nobody answers.

## Settings by environment (optional)

| Name | Meaning |
|---|---|
| `PORT` | port, default `8099` |
| `DATA_DIR` | folder for the database, uploaded recordings and temporary files |
| `DEEP_FILTER` | path of `deep-filter` if it is not found by itself |
| `LIVE_CHIPS` | `1` allows live content on chips. Only with a TeddyCloud that has [issue 606](https://github.com/toniebox-reverse-engineering/teddycloud/issues/606) fixed |
| `PUBLIC_URL` | address TeddyCloud reaches TeddyGator at, e.g. `http://192.168.178.20:8099`. Written on live chips. Without it, TeddyGator takes the host name of the request and puts `http://` in front of it. Behind a proxy that is rarely right, so set it there |
| `ALLOWED_HOSTS` | names TeddyGator answers to besides addresses and names of the home network, separated by commas, e.g. `teddygator.example.org`. Needed when you open it under an own domain (reverse proxy, Tailscale name) and have set no password. `*` allows any name. The name in `PUBLIC_URL` counts as well. See "Behind a proxy" |
| `TEDDYCLOUD_URL` | address of TeddyCloud, used until another one is saved in the settings |
| `AUDIOBOOKSHELF_URL`, `AUDIOBOOKSHELF_TOKEN` | the same for Audiobookshelf |
| `NAVIDROME_URL`, `NAVIDROME_USER`, `NAVIDROME_PASSWORD` | the same for Navidrome |

## Check

1. `curl http://<server>:8099/api/health` answers with `{"ok":true,"version":"…"}`. The version is also at the bottom of the settings page.
2. The settings page shows all your boxes with the names from TeddyCloud.
3. Upload a short recording under "Your files" and listen to "After".
4. Prepare one story. Its status changes to "Ready, length checked".

## When something does not work

The page says what it thinks is wrong. More detail is in the log: `docker logs --tail 100 teddygator`. Every request that another service refused has a line there.

| What you see | What to check |
|---|---|
| "Nobody answers at this address" | Is the service running? Is it the address you use in your browser, with `http://` and the right port? With Docker on the same machine: not `localhost`, see above. With `https://` and a self-made certificate: use `http://` |
| "Something answers there, but it is not …" | The address belongs to something else, or has a path at its end. Enter it without anything after the port |
| "… does not accept the key" (Audiobookshelf) | Create a new API key in Audiobookshelf under settings, API keys, and paste all of it |
| "… its user may not download" (Audiobookshelf) | In Audiobookshelf under settings, users, allow this user to download |
| "User name or password are wrong" (Navidrome) | Try both at Navidrome itself. Upper and lower case count |
| A chip stays at "TeddyCloud has not told me yet …" | The TeddyCloud setting "Dump rUID/auth" is off, see "You need". Switch it on and place the chip again |
| The page says TeddyCloud does not answer | TeddyCloud is off, or its address changed. A new address goes into the settings page |
| TeddyGator stops right after the start | The data folder cannot be written. The log names the folder and the command that helps |
| An upload stops at "The file broke off on its way" | The connection was cut, or a proxy in front cut it off. See "Behind a proxy" |

## Behind a proxy

Give TeddyGator a name of its own, such as `teddygator.example.org`. It cannot live under a path of another site (`example.org/teddygator/`), because its pages ask for their files from the top.

Recordings can be large. Allow up to 1 GB per file and give it time. A complete block for nginx:

```nginx
server {
  listen 443 ssl;
  server_name teddygator.example.org;
  # ssl_certificate and ssl_certificate_key as for your other sites

  client_max_body_size 1100m;

  location / {
    proxy_pass http://192.168.178.20:8099;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_request_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;
  }
}
```

Under an own domain, such as `teddygator.example.org`, TeddyGator shows a page saying that it does not know this address, as long as no password is set. This keeps websites elsewhere from reaching it through your browser. Either set a password on the settings page (open it by its plain address, `http://<server>:8099`), or start TeddyGator with `ALLOWED_HOSTS=teddygator.example.org`. Addresses and names of the home network (`nas`, `teddygator.local`, `box.fritz.box`, `.lan`, `.home.arpa`) need neither.

Too many wrong passwords lock the sender out for a minute. Behind a proxy that passes on `X-Forwarded-For`, each visitor is counted for itself; without that header, all visitors that come through the proxy share one count.

With `LIVE_CHIPS=1`, also set `PUBLIC_URL` to an address the box-side TeddyCloud can reach, best the direct one without the proxy (`http://192.168.178.20:8099`).

## Messages (optional)

On the settings page under "Messages". TeddyGator writes when a programme could not be updated for more than 24 hours.

| Way | What to enter |
|---|---|
| Home Assistant | its address and a long-lived access token (profile, Security). Then choose the phone. The token can do whatever its user can, so best use a user of its own without admin rights |
| ntfy | server and topic, such as `https://ntfy.sh/some-long-name`, and an access token if the topic is protected |
| Own address | any address that takes JSON by POST: `{"title", "message", "url", "event"}`, with `event` being `test` or `update-failing`. Suits webhooks in Home Assistant, n8n or Node-RED. A key is sent as `Authorization: Bearer` |

The link in a message leads to the address in the browser at the moment of saving. Redirects are not followed, so enter the final address.

## Backup and moving

The settings page saves shelf, settings and the history of the chips in one file and restores it to an empty shelf. Keys, passwords, the settings for messages and the files of own recordings are not in it. To take the recordings along, copy the folder `uploads` and the database from the data folder while TeddyGator is stopped. The folder `covers` can be left out or deleted at any time, it fills up again by itself (about 20 KB for each audiobook or album that was looked at). Never let two instances watch the same series.

## Safety

Without a password everybody in your network can fill chips. Set one on the settings page if others can reach it. Do not expose it to the internet without HTTPS in front of it. The Audiobookshelf key, the Navidrome password and the key for messages are stored in the database file, so protect the data folder and its backups.

## Forgotten password

The password is kept as a hash in the database, so nobody can read it out. Remove it, then set a new one on the settings page. Stop TeddyGator first:

```bash
docker stop teddygator
docker run --rm -v teddygator-data:/data ghcr.io/datenbursche/teddygator:0.17 \
  bun -e 'new (require("bun:sqlite").Database)(process.env.DATA_DIR + "/teddygator.sqlite").run("DELETE FROM setting WHERE key = ?", ["passwordHash"])'
docker start teddygator
```

If you mounted a folder, put it in place of `teddygator-data`. Without Docker, stop TeddyGator and run the `bun -e '…'` part with `DATA_DIR=./data` in front. Until a new password is set, TeddyGator is open to everybody in your network again.

## Update

```bash
docker pull ghcr.io/datenbursche/teddygator:0.17
docker rm -f teddygator
docker run -d --name teddygator --restart unless-stopped -e TZ=Europe/Berlin \
  -p 8099:8099 -v teddygator-data:/data ghcr.io/datenbursche/teddygator:0.17
```

Use the same `docker run` line as at the start, with everything you added to it. The tag `0.17` follows the fixes of that version (0.17.1, 0.17.2, …). For the next version, change the tag in both lines, for example to `0.18`. A tag such as `0.17.0` stays at exactly that one. What is new is in the [changelog](../CHANGELOG.md).

Your data needs no extra step. The volume stays, and a newer TeddyGator brings its database up to date by itself when it starts. After a restart you may have to sign in again.

## Remove

Delete container and volume: `docker rm -f teddygator`, then `docker volume rm teddygator-data`. Prepared stories stay in the TeddyCloud library in the folder `teddygator`, and chips keep playing.

## What the image contains

Besides TeddyGator (AGPL-3.0), the image holds [ffmpeg](https://ffmpeg.org) as packaged by Debian (GPL-2.0-or-later, its source is in the Debian archive, the licence under `/usr/share/doc/ffmpeg/copyright`) and the `deep-filter` program of [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) 0.5.6 (MIT or Apache-2.0, both texts under `/app/assets/licenses/`). Both run as programs of their own.
