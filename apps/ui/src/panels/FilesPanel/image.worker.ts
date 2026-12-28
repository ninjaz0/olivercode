import { serve } from "../../render/session.ts";
import { raster } from "./image.ts";

serve((file: Blob) => raster(file));
