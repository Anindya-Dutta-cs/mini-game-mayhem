# dev-certs

`localhost.key` / `localhost.crt` is a self-signed certificate for localhost
development (SANs: `DNS:localhost`, `IP:127.0.0.1`, `IP:::1`), committed so
that `npm start` can serve **both** `http://localhost:3000` and
`https://localhost:3000` on the single port with no local tooling required.

It is a development certificate. Never use it - or this key - for anything
public-facing; browsers will (correctly) show an untrusted-certificate warning
because it is not signed by any authority you trust.

To silence the one-time browser warning, import the certificate into your
OS trust store:

- **macOS**: `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain server/dev-certs/localhost.crt`
- **Windows**: double-click `localhost.crt` -> Install Certificate -> Local Machine / Current User -> "Trusted Root Certification Authorities"
- **Linux (Debian/Ubuntu)**: `sudo cp server/dev-certs/localhost.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates` (then import into the browser's own trust store if it uses one, e.g. Firefox)

To regenerate: `openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -keyout server/dev-certs/localhost.key -out server/dev-certs/localhost.crt -subj "/CN=mini-game-mayhem localhost dev cert" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1"`
