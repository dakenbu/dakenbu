# Keyboard audio

Each keyboard has 12 pairs of 80 ms press and release samples in mono 32 kHz 16-bit PCM.
Keep the order in sync with `KEY_GROUPS` in [sound.ts](../lib/sound.ts).
The app loads the selected keyboard and plays the two samples on keydown and keyup.

## Mechanical

`mechanical-keys.wav` contains 12 tactile keyboard recordings by **StavSounds**.
All 12 Freesound source pages were checked on 2026-12-13 and identify the recordings as [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
CC0 allows commercial use, modification and redistribution without an attribution requirement.
We keep these credits to document provenance.

The inputs were the HQ preview MP3s from [Clatterbox's tactile pack](https://github.com/zordhalo/clatterbox/tree/0b6049a7a1ce267c84f9c49d18b3ae2292914ea1/src-tauri/resources/packs/tactile).
Its [per-file credits](https://github.com/zordhalo/clatterbox/blob/0b6049a7a1ce267c84f9c49d18b3ae2292914ea1/src-tauri/resources/packs/tactile/CREDITS.md) link each recording to its author.
The [NOTICE](https://github.com/zordhalo/clatterbox/blob/0b6049a7a1ce267c84f9c49d18b3ae2292914ea1/NOTICE) separates these CC0 recordings from the Apache-licensed software.
No Clatterbox code is included.

| Pair | Input | Original recording by StavSounds |
| --- | --- | --- |
| 1 | `down-01.mp3` | [Keyboard_Tactile_12 (766628)](https://freesound.org/people/StavSounds/sounds/766628/) |
| 2 | `down-02.mp3` | [Keyboard_Tactile_13 (766629)](https://freesound.org/people/StavSounds/sounds/766629/) |
| 3 | `down-03.mp3` | [Keyboard_Tactile_14 (766630)](https://freesound.org/people/StavSounds/sounds/766630/) |
| 4 | `down-04.mp3` | [Keyboard_Tactile_15 (766631)](https://freesound.org/people/StavSounds/sounds/766631/) |
| 5 | `down-05.mp3` | [Keyboard_Tactile_2 (766632)](https://freesound.org/people/StavSounds/sounds/766632/) |
| 6 | `down-06.mp3` | [Keyboard_Tactile_3 (766633)](https://freesound.org/people/StavSounds/sounds/766633/) |
| 7 | `down-07.mp3` | [Keyboard_Tactile_4 (766634)](https://freesound.org/people/StavSounds/sounds/766634/) |
| 8 | `down-08.mp3` | [Keyboard_Tactile_5 (766635)](https://freesound.org/people/StavSounds/sounds/766635/) |
| 9 | `down-09.mp3` | [Keyboard_Tactile_6 (766637)](https://freesound.org/people/StavSounds/sounds/766637/) |
| 10 | `down-10.mp3` | [Keyboard_Tactile_7 (766638)](https://freesound.org/people/StavSounds/sounds/766638/) |
| 11 | `down-11.mp3` | [Keyboard_Tactile_8 (766639)](https://freesound.org/people/StavSounds/sounds/766639/) |
| 12 | `down-12.mp3` | [Keyboard_Tactile_9 (766640)](https://freesound.org/people/StavSounds/sounds/766640/) |

We trimmed and split the takes, filtered them, matched their levels, softened peaks and faded the tails.

## Scissor switch and capacitive

Both recordings are [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). We selected individual impacts from each typing session and used the quieter return sounds for keyup.

| Output | Keyboard | Freesound recording | Source for regeneration |
| --- | --- | --- | --- |
| `pantograph-keys.wav` | 2021 MacBook Pro, 14 inch | [Typing on Laptop Keyboard](https://freesound.org/people/justamudkip/sounds/853601/) by **justamudkip** | [macbook.mp3](https://cdn.freesound.org/previews/853/853601_14675142-hq.mp3) |
| `capacitive-keys.wav` | HHKB Professional Hybrid, Topre | [Keyboard Typing 2 (HHKB, Topre)](https://freesound.org/people/grcekh/sounds/546033/) by **grcekh** | [hhkb.mp3](https://cdn.freesound.org/previews/546/546033_12206738-hq.mp3) |

To regenerate the two WAVs, save the linked HQ previews under the names above and run the following from the repository root with FFmpeg on your path.

```sh
node scripts/generate-key-sounds.mjs /path/to/macbook.mp3 /path/to/hhkb.mp3
```

The script checks the source hashes before using the recorded timestamps, filters the audio, fades each cut, matches loudness and softens peaks.
The built-in WAVs are ready to use. Building and running the app requires no source downloads or FFmpeg.

## Desk reflections

`desk-reflections.wav` is an original synthetic stereo impulse response for a nearby keyboard.
It contains only the early reflections and a short diffuse tail, stored at 8× gain (200 ms, 48 kHz, 16-bit PCM).
The direct signal and reflection level are mixed at playback time.
