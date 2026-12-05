/*
 * Layer order: later layers override what earlier ones set in update, and draw on top. A layer's span may
 * reach outside its beat (to ease in or hand a pose over); it then runs there too.
 *
 * Contract (frozen after the foundation).
 */
import type { Layer } from "../frame";
import { arriveLayer } from "./arrive";
import { baseLayer } from "./base";
import { exampleLayer } from "./example";
import { imagineLayer } from "./imagine";
import { joinLayer } from "./join";
import { nightLayer } from "./night";
import { rewindLayer } from "./rewind";
import { stepInLayer } from "./stepIn";
import { studyLayer } from "./study";
import { tracksLayer } from "./tracks";
import { walkerLayer } from "./walker";
import { worryLayer } from "./worry";

export const LAYERS: readonly Layer[] = [
  baseLayer,
  imagineLayer,
  worryLayer,
  walkerLayer,
  arriveLayer,
  joinLayer,
  stepInLayer,
  rewindLayer,
  tracksLayer,
  studyLayer,
  exampleLayer,
  nightLayer,
];
