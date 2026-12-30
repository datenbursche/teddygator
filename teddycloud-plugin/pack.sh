#!/bin/sh
# Packs the plugin after a change: teddygator.zip with the folder "teddygator" inside.
cd "$(dirname "$0")" && rm -f teddygator.zip && zip -qrX teddygator.zip teddygator -x '*/.*'
