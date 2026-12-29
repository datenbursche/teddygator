# Running TeddyGator

## You need

- TeddyCloud 0.7 or newer, with at least one box connected
- In TeddyCloud the setting `cloud.dumpRuidAuthContentJson` must be on (it stores the token of a chip). Without it TeddyGator cannot tell blank chips from bought figures and writes none.
- At least one source:
  - Audiobookshelf and an API key of a user who may read and download the libraries
  - Navidrome and a normal user account, best one of its own without admin rights
  - the ARD Audiothek, which needs nothing but access to the internet
- Docker, or Bun 1.3 and ffmpeg. For the best noise removal also `deep-filter` 0.5.6 from [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6) in the path. The image brings it along, and without it ffmpeg does the work alone.

## Start

```bash
docker run -d --name teddygator --restart unless-stopped -e TZ=Europe/Berlin \
  -p 8099:8099 -v teddygator-data:/data ghcr.io/datenbursche/teddygator:0.16
```

The image is there for PCs (amd64) and ARM computers (arm64). To build it yourself: `docker build -t teddygator .`, then use `teddygator` as its name.

If you mount a folder instead of a volume, user `99`, group `100` must be able to write to it.

Without Docker: `bun install`, then `DATA_DIR=./data bun start`.

Open `http://<server>:8099` and enter the address of your TeddyCloud. The address and key of Audiobookshelf and the account of Navidrome go into the settings page. If it has several libraries, TeddyGator asks which ones it may show.

## Settings by environment (optional)

| Name | Meaning |
|---|---|
| `PORT` | port, default `8099` |
| `DATA_DIR` | folder for the database, uploaded recordings and temporary files |
| `DEEP_FILTER` | path of `deep-filter` if it is not found by itself |
| `LIVE_CHIPS` | `1` allows live content on chips. Only with a TeddyCloud that has [issue 606](https://github.com/toniebox-reverse-engineering/teddycloud/issues/606) fixed |
| `PUBLIC_URL` | address TeddyCloud reaches TeddyGator at, e.g. `http://192.168.1.10:8099`. Written on live chips. Without it, the address in the browser is used |
| `TEDDYCLOUD_URL` | address of TeddyCloud, used until another one is saved in the settings |
| `AUDIOBOOKSHELF_URL`, `AUDIOBOOKSHELF_TOKEN` | the same for Audiobookshelf |
| `NAVIDROME_URL`, `NAVIDROME_USER`, `NAVIDROME_PASSWORD` | the same for Navidrome |

## Check

1. `curl http://<server>:8099/api/health` answers with `ok`.
2. The settings page shows all your boxes with the names from TeddyCloud.
3. Upload a short recording under "Your own" and listen to "After".
4. Prepare one story. Its status changes to "Ready, length checked".

## Behind a proxy

Recordings can be large. Allow up to 1 GB per file and give it time, for nginx:

```nginx
client_max_body_size 1100m;
proxy_request_buffering off;
proxy_read_timeout 300s;
```

## Messages (optional)

On the settings page under "Messages". TeddyGator writes when a programme could not be updated for more than 24 hours.

| Way | What to enter |
|---|---|
| Home Assistant | its address and a long-lived access token (profile, Security). Then choose the phone. The token can do whatever its user can, so best use a user of its own without admin rights |
| ntfy | server and topic, such as `https://ntfy.sh/some-long-name`, and an access token if the topic is protected |
| Own address | any address that takes JSON by POST: `{"title", "message", "url", "event"}`, with `event` being `test` or `update-failing`. Suits webhooks in Home Assistant, n8n or Node-RED. A key is sent as `Authorization: Bearer` |

The link in a message leads to the address in the browser at the moment of saving. Redirects are not followed, so enter the final address.

## Backup and moving

The settings page saves shelf, settings and the history of the chips in one file and restores it to an empty shelf. Keys, passwords, the settings for messages and the files of own recordings are not in it. To take the recordings along, copy the folder `uploads` and the database from the data folder while TeddyGator is stopped. The folder `covers` can be left out or deleted at any time, it fills up again by itself (about 20 KB for each audiobook or album). Never let two instances watch the same series.

## Safety

Without a password everybody in your network can fill chips. Set one on the settings page if others can reach it. Do not expose it to the internet without HTTPS in front of it. The Audiobookshelf key, the Navidrome password and the key for messages are stored in the database file, so protect the data folder and its backups.

## Update and remove

Update: pull or build the new image, remove the container and start it again with the same volume.

Remove: delete container and volume. Prepared stories stay in the TeddyCloud library in the folder `teddygator`, and chips keep playing.
