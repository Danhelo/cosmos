/*
 * Layer order: later layers override what earlier ones set in update, and draw on top. A layer's span may
 * reach outside its beat (to ease in or hand a pose over); it then runs there too.
 */
import type { Layer } from "../frame";
import { arriveLayer } from "./arrive";
import { baseLayer } from "./base";
import { claimLayer } from "./claim";
import { imagineLayer } from "./imagine";
import { nightLayer } from "./night";
import { rewindLayer } from "./rewind";
import { spreadLayer } from "./spread";
import { tracksLayer } from "./tracks";
import { worryLayer } from "./worry";

export const LAYERS: readonly Layer[] = [
  baseLayer, imagineLayer, worryLayer, arriveLayer, claimLayer, spreadLayer, rewindLayer, tracksLayer, nightLayer,
];
