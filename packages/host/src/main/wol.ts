/**
 * Wake-on-LAN helper: sends a local UDP magic packet (port 9) directly over
 * the LAN to wake a sleeping/powered-off remote PC without needing any cloud.
 */

import dgram from "node:dgram";

export function buildMagicPacket(macAddress: string): Buffer {
  const clean = macAddress.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length !== 12) {
    throw new Error(`Geçersiz MAC adresi: ${macAddress}`);
  }
  const macBytes = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) {
    macBytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

export function sendLocalWakeOnLan(
  macAddress: string,
  broadcastAddress = "255.255.255.255",
  port = 9,
): Promise<void> {
  const packet = buildMagicPacket(macAddress);
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    socket.once("error", (err) => {
      try {
        socket.close();
      } catch {}
      reject(err);
    });
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {}
      socket.send(packet, 0, packet.length, port, broadcastAddress, (err) => {
        try {
          socket.close();
        } catch {}
        if (err) reject(err);
        else resolve();
      });
    });
  });
}
