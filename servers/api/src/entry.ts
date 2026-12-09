import { runServiceMain } from "@vegakey/runtime-config";
import { startProductionVegakeyApi } from "@vegakey/server-runtime/api/start";

await runServiceMain("Vegakey API", startProductionVegakeyApi);
