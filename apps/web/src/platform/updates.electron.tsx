import { FeatureIntroNotice } from "#renderer/features/feature-intro/feature-intro";
import {
  ComposerUpdateNotice as ComposerUpdate,
  PageUpdateNotice as PageUpdate,
} from "#renderer/features/settings/update-notice";

export { UpdateOwner } from "#renderer/routes/-update-owner";
export { RailUpdatePill } from "#renderer/features/settings/update-notice";

// A feature's intro takes the update notice's place, never beside it (feature-intro.css).
export const PageUpdateNotice = () => (
  <>
    <PageUpdate />
    <FeatureIntroNotice placement="page" />
  </>
);
export const ComposerUpdateNotice = () => (
  <>
    <ComposerUpdate />
    <FeatureIntroNotice placement="composer" />
  </>
);
