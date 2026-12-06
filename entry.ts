// entry.ts — نقطه‌ی ورود باندل تست‌ها (build.mjs) — صادرات موردنیاز test-ms.mjs / click-test.mjs
export {
  handleMultiSchoolRequest,
  handleMsTgUpdate,
  ensureSchoolTables,
  SUPER_ADMIN_PASSWORD,
} from "./src/multi-school";
export { buildSchoolHtml } from "./src/multi-school-client";
export {
  handleLiveClassRequest,
  getLiveRoomPublicStatus,
  getLiveRoomsStats,
} from "./src/live-class";
export {
  pelInit,
  pelHandle,
  pelGet,
  pelPut,
  pelServeFile,
  pelInjectApiBase,
} from "./src/pel";
export { createBot } from "./src/core";
