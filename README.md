# Siffle

Whistle a tune, see it as notes, fix it, export MIDI. A mobile-first web app that runs entirely in the browser.

Sound is analysed on the device and never stored or sent: only pitch and timing numbers leave the audio thread.

## Use it

1. Pick **Whistle** or **Hum**, set the tempo and length.
2. Tap the red button, wait for the four count-in clicks, then whistle along with the click.
3. The notes appear in the piano roll, snapped to the rhythm grid. Fix them by hand:
   - tap empty space to add a note, tap a note to select it
   - drag a note to move it, drag its right edge to resize it
   - **Octave** buttons move everything up or down (whistling sits two octaves above where it is shown)
4. **Key** shows the detected key. Tap it to see the likely keys with the reasons, pick one, transpose, hear the tune in another mode, snap recorded notes to the scale, or show only the scale's rows.
5. **Export MIDI** opens the share sheet on a phone, or downloads the file on a computer.

Songs are saved in the browser automatically. **Songs** lists them, starts a new one, and saves or opens a song file (`.siffle.json`) as a backup.

## Develop

```sh
npm install
npm run dev     # local server, also reachable from a phone on the same network
npm test        # transcription, quantization and MIDI tests on synthetic audio
npm run build
npm run eval    # score real recorded takes (needs the private fixtures repo next to this one)
```

Microphone access needs HTTPS or `localhost`. To try it on a phone during development, use the deployed GitHub Pages build or a tunnel.

## Test takes

Open the app with `?debug=1` to keep the audio of a take in memory and save it, with its corrected notes as the answer key, as a WAV and a JSON file. These live in a private repo, never in this one; `npm run eval` scores the algorithm against them.

## Status

Milestones 1 and 2 of the [implementation plan](https://claude.ai/artifact/NS6wA5nScJ5Gc6qzwQpnYE): whistle to a click, notes, piano roll editing, playback, MIDI export; key and mode detection with explanations, scale display and snapping, transpose and change of mode, song list and project files.

Next: chord suggestions with explanations (milestone 3), sections and overdubs, staff notation.
