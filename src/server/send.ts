/**
 * Sends a large body piece by piece and says beforehand how long it is.
 * TeddyCloud refuses a body without a length, and both fetch and node:http of Bun 1.3 leave it out as soon as a
 * stream is sent. Reading the file first would hold it in memory several times. So this speaks HTTP itself, just enough for one answer.
 */
import { connect } from "node:net";
import { connect as connectSecurely } from "node:tls";

export class SendTimeout extends Error {}
const LONGEST_ANSWER = 64 * 1024, BLOCK = 64 * 1024;

/** Resolves with the status of the answer. An early refusal ends the sending. */
export function post(address: string, type: string, size: number, body: AsyncIterable<Uint8Array>, timeoutMs: number): Promise<number> {
  const url = new URL(address), secure = url.protocol === "https:", host = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const target = { host, port: Number(url.port) || (secure ? 443 : 80) };
    const socket = secure ? connectSecurely({ ...target, ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }) }) : connect(target);
    let over = false, answer = "", wake = () => {};
    const finish = (end: () => void) => { if (over) return; over = true; clearTimeout(timer); end(); socket.destroy(); wake(); };
    const fail = (error: Error) => finish(() => reject(error));
    const timer = setTimeout(() => fail(new SendTimeout(`No answer after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);

    const send = async () => {
      const write = async (piece: Uint8Array) => { if (!over && !socket.write(piece) && !over) await new Promise<void>((next) => { wake = next; }); };
      // Small pieces travel together. TeddyCloud 0.7 stops reading and still answers OK, with an empty file, when the
      // lines before the content arrive on their own: the content has to begin in the same packet.
      let waiting: Uint8Array[] = [], bytes = 0;
      const flush = async () => { const block = Buffer.concat(waiting); waiting = []; bytes = 0; await write(block); };
      const add = async (piece: Uint8Array) => { waiting.push(piece); bytes += piece.length; if (bytes >= BLOCK) await flush(); };
      await add(Buffer.from(`POST ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nContent-Type: ${type}\r\nContent-Length: ${size}\r\nAccept: */*\r\nConnection: close\r\n\r\n`));
      let sent = 0;
      for await (const piece of body) { if (over) return; sent += piece.length; await add(piece); }
      await flush();
      if (sent !== size) throw new Error(`The file changed while it was sent: ${sent} of ${size} bytes`);
    };
    socket.once(secure ? "secureConnect" : "connect", () => void send().catch(fail));
    socket.on("drain", () => wake());
    socket.on("error", fail);
    // Bun tells only about the "end" while something is still waiting to be sent.
    for (const event of ["end", "close"]) socket.on(event, () => fail(new Error("The connection was closed without an answer")));
    socket.on("data", (data: Uint8Array) => {
      answer += Buffer.from(data).toString("latin1");
      for (let end = answer.indexOf("\r\n\r\n"); end >= 0; end = answer.indexOf("\r\n\r\n")) {
        const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(answer)?.[1]);
        if (!status) return fail(new Error("The answer is not HTTP"));
        if (status >= 200) return finish(() => resolve(status));
        answer = answer.slice(end + 4); // "100 Continue" and the like
      }
      if (answer.length > LONGEST_ANSWER) fail(new Error("The answer is too long"));
    });
  });
}
