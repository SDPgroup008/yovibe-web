import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { eligibleWalletCountries, type CountryCode, type CountrySelection } from '../config/countries';
import { resolveDiscoveryCountry, saveDiscoveryCountry } from '../services/countryPreference';
import { dataCache } from '../utils/cache';

type CountryContextValue = {
  country: CountrySelection;
  ready: boolean;
  selectCountry: (country: CountrySelection) => void;
  eligibleCountries: CountryCode[];
  availability: 'loading' | 'ready' | 'error';
  refreshCountries: () => Promise<void>;
};

const CountryContext = createContext<CountryContextValue | null>(null);

export function CountryProvider({ children }: { children: React.ReactNode }) {
  const [country, setCountry] = useState<CountrySelection>('ALL');
  const [ready, setReady] = useState(false);
  const selectedManually = useRef(false);
  const [eligibleCountries, setEligibleCountries] = useState<CountryCode[]>([]);
  const [availability, setAvailability] = useState<'loading' | 'ready' | 'error'>('loading');
  const requestVersion = useRef(0);

  const refreshCountries = useCallback(async () => {
    const version = ++requestVersion.current;
    setAvailability('loading');
    try {
      const { default: SupabaseService } = await import('../services/SupabaseService');
      const codes = await SupabaseService.getUpcomingEventCountries();
      if (version !== requestVersion.current) return;
      setEligibleCountries(eligibleWalletCountries(codes));
      setAvailability('ready');
    } catch {
      if (version === requestVersion.current) setAvailability('error');
    }
  }, []);

  useEffect(() => {
    void refreshCountries();
    const unsubscribe = dataCache.onEventInvalidated(() => { void refreshCountries(); });
    return () => { requestVersion.current++; unsubscribe(); };
  }, [refreshCountries]);

  useEffect(() => {
    let active = true;
    resolveDiscoveryCountry().then((detected) => {
      if (!active) return;
      if (!selectedManually.current) setCountry(detected);
      setReady(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (ready && availability === 'ready' && country !== 'ALL' && !eligibleCountries.includes(country)) {
      setCountry('ALL');
    }
  }, [ready, availability, country, eligibleCountries]);

  const selectCountry = useCallback((selection: CountrySelection) => {
    selectedManually.current = true;
    setCountry(selection);
    setReady(true);
    void saveDiscoveryCountry(selection).catch(() => {
      // Continue with the current selection when browser storage is unavailable.
    });
  }, []);

  return <CountryContext.Provider value={{ country, ready, selectCountry, eligibleCountries, availability, refreshCountries }}>{children}</CountryContext.Provider>;
}

export function useCountry(): CountryContextValue {
  const context = useContext(CountryContext);
  if (!context) throw new Error('useCountry must be used within CountryProvider');
  return context;
}
