#!/bin/bash
set -euo pipefail

echo "Exporting transverse IC (session cmrdrj68y0001ju8zh0ncl34k)..."
SESSION_ID='cmrdrj68y0001ju8zh0ncl34k' npx tsx prisma/export-transverse-ic.ts --out '/Users/staceywelton/Desktop/Handsy Platform/Human Geometry Assets/Participants/Alexa/Working Analysis/alexa-transverse-ic-export.json'

echo "Exporting longitudinal (session cmrdrenuw0001hb8zya1tfbuu)..."
SESSION_ID='cmrdrenuw0001hb8zya1tfbuu' npx tsx prisma/export-longitudinal.ts --out '/Users/staceywelton/Desktop/Handsy Platform/Human Geometry Assets/Participants/Alexa/Working Analysis/alexa-longitudinal-export.json'
