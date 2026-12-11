FIH PERSON SELLER - SOCKET.IO BUILD

This build uses a Socket.IO server for online rooms. A static itch.io ZIP alone cannot run that server.
The included Node.js app serves the game and the Socket.IO endpoint from one web service.

RUN LOCALLY
1. Install Node.js 18 or newer.
2. In this folder, run: npm install
3. Run: npm start
4. Open http://localhost:3000
5. Open the same address on another device on the same Wi-Fi, or use a publicly hosted Node.js web service for players on other networks.

HOSTING
Deploy this folder as a Node.js web service and use its public HTTPS URL to play. Keep the game and
Socket.IO server on the same origin. The server listens on the PORT environment variable used by most
Node hosting services.

ROOM FLOW
One player selects Battle Royale and hosts a room. Other players enter the four-character room code.
The server keeps the room roster and relays match events to connected players.

CREDITS:
Heart by Poly by Google [CC-BY] (https://creativecommons.org/licenses/by/3.0/) via Poly Pizza (https://poly.pizza/m/8RA5hHU5gHK)
shield by abdallah hegazy [CC-BY] (https://creativecommons.org/licenses/by/3.0/) via Poly Pizza (https://poly.pizza/m/0ssZecQb8IU)
Gold Bag by Quaternius (https://poly.pizza/m/vFFblhnHtb)
Coin by Quaternius (https://poly.pizza/m/7IrL01B97W)
