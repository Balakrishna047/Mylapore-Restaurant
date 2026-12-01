'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export interface RestaurantContact {
  phone: string | null;
  email: string | null;
  address: string | null;
}

let cached: RestaurantContact | null = null;
let inflight: Promise<RestaurantContact> | null = null;

function load(): Promise<RestaurantContact> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api
      .getRestaurantInfo()
      .then((d: any) => {
        cached = { phone: d?.phone || null, email: d?.email || null, address: d?.address || null };
        return cached;
      })
      .catch(() => {
        inflight = null;
        return { phone: null, email: null, address: null };
      });
  }
  return inflight;
}

/** Contact details from GET /restaurants/info (null fields until loaded or if unavailable). */
export function useRestaurantInfo(): RestaurantContact {
  const [info, setInfo] = useState<RestaurantContact>(cached || { phone: null, email: null, address: null });
  useEffect(() => {
    let live = true;
    load().then((d) => live && setInfo(d));
    return () => {
      live = false;
    };
  }, []);
  return info;
}
