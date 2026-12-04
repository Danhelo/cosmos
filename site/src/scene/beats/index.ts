/*
 * Layer order: later layers override what earlier ones set in update, and draw on top. A layer's span may
 * reach outside its beat (to ease in or hand a pose over); it then runs there too.
 */
import type { Layer } from "../frame";
import { arriveLayer } from "./arrive";
import { baseLayer } from "./base";
import { cosmosLayer } from "./cosmos";
import { imagineLayer } from "./imagine";
import { rewindLayer } from "./rewind";
import { spreadLayer } from "./spread";
import { tracksLayer } from "./tracks";
import { waitLayer } from "./wait";
import { waysLayer } from "./ways";
import { worryLayer } from "./worry";

export const LAYERS: readonly Layer[] = [
  baseLayer, imagineLayer, worryLayer, waitLayer, arriveLayer, spreadLayer, rewindLayer, tracksLayer, waysLayer, cosmosLayer,
];
