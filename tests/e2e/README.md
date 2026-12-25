# Does it really stay in sync?

Two separate browsers join one room and sing a whole song. The app is not modified or trusted: the tests
listen to the sound each person would hear.

    npm run build
    node --test tests/e2e/tools.e2e.ts                    # is the ruler straight? about a minute
    SCENARIO=opposite node --test tests/e2e/app.e2e.ts    # one connection, 2 to 4 minutes; also lopsided, slow

Run one at a time. Several at once starve the browsers of CPU, and the music really does wobble then.

| Variable | Effect |
| --- | --- |
| `SCENARIO` | Only scenarios whose name contains this |
| `KEEP_AUDIO=folder` | Save what each side heard as WAV files |
| `BENCH=1` | Test the singing engine without the app or video around it |
| `NO_CAMERA=1` | Full app, no video |

**Distance.** Browser throttling does not affect WebRTC, so `lib/network.ts` relays every call packet with its own
delay, jitter and loss. `tools.e2e.ts` confirms the delay from WebRTC's round trip and from the sound itself.

**Singers.** `page/ear.worklet.js` listens to what the page plays and sings the next note on the beat it hears. Track, A
and B each have their own five pitches, so every note says who made it and for which beat.

**What this cannot show.** The singers have perfect timing. There is no echo from speakers, no room, no real headphone or
microphone. Simulated devices report their delay honestly, which Bluetooth headphones often do not. Only Chromium is
covered.
