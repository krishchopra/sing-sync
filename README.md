# sing-sync

A karaoke web app for two people in different places.

On an ordinary call, each person hears the other late, so singing together falls apart. In sing-sync, one person leads at a time. Their voice and the music are sent as one mix, and the other person sings along to what they hear. The lead can change with each part of the song. Harmonies recorded over one chorus are played back in later ones, and at the end you both hear the full duet with the voices lined up.

The leader can't hear the other person's harmony live; it comes back in a repeated chorus or in the final duet.

## Run it locally

You need Node 22 or newer.

```sh
npm install
npm run dev
```

Open the address it prints and start a room, then open the room's link in a second browser window. Wear headphones, because the microphone would otherwise pick up the music.

For the production build, run `npm run build` and then `npm start`. It uses port 3000 unless you set `PORT`.

Browsers only allow the microphone on `localhost` or over https. To sing with someone in another place, you need to host the app with https.

## Host it on AWS

`deploy/aws.yaml` is a CloudFormation file. It creates one small EC2 server for the app, the rooms, and the call relay, and puts CloudFront in front of it for https. AWS charges for these until you delete the stack.

1. Download [`deploy/aws.yaml`](https://raw.githubusercontent.com/krishchopra/sing-sync/main/deploy/aws.yaml).
2. In AWS, open CloudFormation and choose **Create stack**.
3. Upload the file and keep the default settings.
4. Wait about 10 minutes, then open the stack's **Outputs** tab. The app's address is next to `AppAddress`.

The server checks `main` every 5 minutes and updates itself when nobody is in a room.

You can also use another host that runs Node and allows WebSockets. Run a single instance, because rooms are kept in memory and there is no database.

### Use your own domain

`deploy/aws-domain.yaml` adds a second address for the same server. It doesn't change the first stack, and the `AppAddress` link keeps working.

1. Open your server in the EC2 console and copy its **Public DNS**.
2. Switch the console to **US East (N. Virginia)**. In CloudFormation, create a stack from [`deploy/aws-domain.yaml`](https://raw.githubusercontent.com/krishchopra/sing-sync/main/deploy/aws-domain.yaml). Enter your domain, such as `sing.example.com`, and the server's Public DNS.
3. The stack waits for you to prove that you own the domain. Open the certificate in AWS Certificate Manager and add its CNAME record to your DNS.
4. When the stack finishes, add a CNAME record from your domain to the `CnameTarget` value in the **Outputs** tab.

Keep the certificate's CNAME record, because AWS uses it to renew the certificate.

## Add a song

In a room, choose **Change song** and add an audio file of up to 40 MB. A karaoke or instrumental version works best. The app searches [LRCLIB](https://lrclib.net) for timed lyrics. You can also paste the lyrics and tap along once to time them.

Then choose who sings each part. Tap a single line to change only that line.

The server keeps your file in memory so that your partner can load it, and deletes it about an hour after you both leave. Your browser also saves the song, its timing, and your part choices for next time.

## Settings

These are environment variables for the server.

| Variable | What it does |
| --- | --- |
| `PORT` | Port for `npm start`. The default is 3000. |
| `TURN_HOST`, `TURN_SECRET` | Public IP address and shared secret of your own coturn relay. `deploy/setup.sh` sets both. |
| `ICE_SERVERS` | A list of STUN and TURN servers from another provider. It is ignored when the two settings above are set. |

Calls connect directly when they can and use the relay when they can't. With none of the relay settings, the app uses one public STUN server and no relay, so calls on some mobile and office networks won't connect.

## Code

- `src/app`: the screens, the call, and adding songs
- `src/sync`: the sync engine, which handles timing, lead changes, recorded harmonies, and the final duet
- `src/shared`: types shared by the app, the engine, and the server
- `server`: rooms, call setup, and song sharing
- `deploy`: the AWS setup

## Tests

- `npm test` runs the unit tests.
- `npm run test:app` clicks through the app in two browsers.
- `npm run test:e2e` measures timing with simulated singers on slow and unreliable connections. It takes about 6 minutes.

The browser tests use Chromium only.

## Demo song

"My Bonnie Lies over the Ocean" is a traditional song in the public domain. `npm run make:demo` generates its backing track and needs ffmpeg.
