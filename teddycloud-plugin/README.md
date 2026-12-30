# TeddyGator in the menu of TeddyCloud

A small plugin that adds "TeddyGator" to TeddyCloud. It only opens the page: TeddyGator itself runs as its own service, see the [README](../README.md#run-it).

## Install

1. Download [teddygator.zip](teddygator.zip).
2. Unzip it into the folder `data/www/plugins` of your TeddyCloud, so that `data/www/plugins/teddygator/plugin.json` exists. With Docker that is the folder or volume mounted at `/teddycloud/data/www/plugins`, see below. If your TeddyCloud can add plugins on its page (Community, Plugins), you can also choose the file there.
3. Reload TeddyCloud. "TeddyGator" is now in the menu of the home page and under Community, Plugins.

### No plugins folder in Docker?

The Docker example of TeddyCloud mounts one, older set-ups often do not. Then add a folder of your server at `/teddycloud/data/www/plugins`, for example `-v /path/to/teddycloud/plugins:/teddycloud/data/www/plugins` (on Unraid: edit the container, "Add another Path"), and unzip the plugin into that folder. Without it the plugin is gone after the next update of TeddyCloud.

## Use

The first time it asks for the address of TeddyGator, for example `http://192.168.178.20:8099`. The browser remembers it. After that, one click in the menu opens TeddyGator, and "back" leads to TeddyCloud again. "Change address" is there for a moment every time it opens, and whenever TeddyGator does not answer.

If TeddyCloud is opened with `https://` and TeddyGator with `http://`, the browser does not let the plugin look whether TeddyGator is there. Press "Open anyway".

To give all browsers the address at once, write it into `PRESET` at the top of `teddygator/script.js`.

It speaks German and English and is light or dark, like TeddyCloud. Nothing is loaded from the internet, and the address stays in your browser.

## Remove

Delete the folder `data/www/plugins/teddygator`.

## Change it

Run `./pack.sh` after a change. A test checks that the zip holds the same files as the folder.

Licence: AGPL-3.0-only, like TeddyGator. The fonts Baloo 2 and Hanken Grotesk have their own licence (SIL OFL 1.1), which is included.
