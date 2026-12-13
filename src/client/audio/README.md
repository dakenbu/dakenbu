# Mechanical keyboard audio

## Recordings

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

Each pair occupies two consecutive 80 ms slots (press and release) in mono 32 kHz 16-bit PCM.
We trimmed and split the takes, filtered them, matched their levels, softened peaks and faded the tails.
Keep this order in sync with `KEY_GROUPS` in [sound.ts](../lib/sound.ts).

## Desk reflections

`desk-reflections.wav` is an original synthetic stereo impulse response for a nearby keyboard.
It contains only the early reflections and a short diffuse tail, stored at 8× gain (200 ms, 48 kHz, 16-bit PCM).
The direct signal and reflection level are mixed at playback time.
