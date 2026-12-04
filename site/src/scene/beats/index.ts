/* Layer order: later layers override what earlier ones set in update, and draw on top. */
import type { Layer } from "../frame";
import { baseLayer } from "./base";
import { forkLayer } from "./fork";
import { levelsLayer } from "./levels";
import { rumourLayer } from "./rumour";
import { skyLayer } from "./sky";

export const LAYERS: readonly Layer[] = [baseLayer, rumourLayer, levelsLayer, forkLayer, skyLayer];
