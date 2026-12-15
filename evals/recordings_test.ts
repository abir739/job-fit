// Offline eval check (no AI call): every recorded model answer still passes
// the Edge Function's validator unchanged. Run with --allow-read=evals.
import { assertEquals } from "jsr:@std/assert@1";
import { validateAnalysis } from "../supabase/functions/analyze-job/validate.ts";

const dir = new URL("./recordings/", import.meta.url);
const files: string[] = [];
try {
  for await (const e of Deno.readDir(dir)) {
    if (e.name.endsWith(".json")) files.push(e.name);
  }
} catch (e) {
  if (!(e instanceof Deno.errors.NotFound)) throw e;
}

Deno.test({
  name: "recorded answers pass the validator unchanged",
  ignore: files.length === 0, // no live run recorded yet
  fn: async () => {
    for (const name of files) {
      const { analysis } = JSON.parse(
        await Deno.readTextFile(new URL(name, dir)),
      );
      const checked = validateAnalysis(analysis);
      assertEquals(checked, { ok: true, analysis }, name);
    }
  },
});
