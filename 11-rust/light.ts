"use client";

import { useRef } from "react";
import { useQuality } from "../shared/engine/quality";

// The tier the visit started on, never the live one, so Auto stepping down later rebuilds nothing in view.
export function useStartTier() {
  const tier = useQuality().tier;
  return useRef(tier).current;
}
