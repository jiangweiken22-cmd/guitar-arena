# Daily-card character references

Server-only exports of existing reviewed built-in artwork. These files must never
be copied into `dist/`, Vite `public/`, or the authenticated-shared
`media/builtins/characters` tree. `access: ken` entries remain account-private.
Runtime copies are under the owning user's `daily-cards/<card>/characters/`.

Only 12 complete base drawings are approved for daily-card composition. The old
72 reaction cutouts contain incorrectly transparent facial/body regions; they
are excluded even though their decoded hashes and PNG alpha are valid. An alpha
channel alone is not evidence of a visually complete cutout.

Reproduce offline with `python3 scripts/prepare-daily-card-characters.py` (Pillow).
It performs no generation or network calls. Every exported PNG preserves the
source image's decoded RGBA pixels exactly. `manifest.json` records source and
output SHA-256, decoded RGBA SHA-256, dimensions, alpha range, visible bounds,
existing built-in review basis, pose, and character version. It is the exact
server-only release inventory; no recursive copy from public is permitted.

The release gate packages the manifest and only its listed PNGs beside these
runtime modules. It checks the exact reviewed inventory and hashes; release
tests and staging decode every extracted PNG and make a real 9:16 composition
without repository dependencies. Every entry stays out of public HTTP paths.
This pipeline is excluded from the earlier production chest seal release.

Generated custom reactions have no distinct pose approval and are not used.
Custom characters fall back to their exact approved transparent PNG base; JPEG,
opaque, missing, pending, wrong owner/version, or changed hash fails before any
background image call. Existing ready cards are immutable. Old queued snapshots
may recover only the exact frozen approval/version, never today's roster.

Full-card output is 1152×2048 PNG. Background and final composite receive separate
QC. Local composition/QC retry reuses a hash-checked background; a rejected
background or duplicate image gets a fresh attempt. Identity is established by
approved source hashes and the render manifest; name-only vision QC is not proof
of identity. Existing poses do not establish correct guitar fingering: reviewed
knowledge and practice instructions stay outside the image.

Automated checks validate exact assets, deterministic pixels, full-cast bounds,
privacy, corruption/link rejection, and retry call counts. Plain-background
local previews are engineering fixtures. Final scene lighting, perspective,
pose/knowledge fit and grounding still require a real-background visual check.
