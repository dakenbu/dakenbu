import { DurableObject } from "cloudflare:workers";
import { handle, type Command } from "./karuta-state";

export class Karuta extends DurableObject {
  async fetch(request: Request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const cmd = await request.json<Command>();
      const view = await handle(this.ctx.storage, cmd);
      return view ? Response.json(view) : Response.json({}, { status: 403 });
    });
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(() => handle(this.ctx.storage));
  }
}
