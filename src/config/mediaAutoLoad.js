// Media auto-load budgets, in megabytes.
//
// These values are baked into the build as defaults. To change a budget without
// redeploying QuadChat, edit the live Firestore document `settings/app` and add
// (or update) the `mediaAutoLoad` field:
//
//   mediaAutoLoad: {
//     low:  { imageMB: 4,  videoMB: 8   },
//     mid:  { imageMB: 10, videoMB: 30  },
//     high: { imageMB: 20, videoMB: 100 }
//   }
//
// Every connected client picks the change up on its next settings snapshot.
// Partial overrides are fine: any tier or kind you leave out keeps the value
// below. Values are clamped to 0–500 MB; invalid entries fall back to the
// defaults.
export const MEDIA_AUTO_LOAD_CONFIG = Object.freeze({
  low: Object.freeze({ imageMB: 4, videoMB: 8 }),
  mid: Object.freeze({ imageMB: 10, videoMB: 30 }),
  high: Object.freeze({ imageMB: 20, videoMB: 100 })
});

export const MEDIA_AUTO_LOAD_MAX_MB = 500;
