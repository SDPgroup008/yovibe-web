import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, StyleSheet, ScrollView, ActivityIndicator, TouchableOpacity,
  Dimensions, RefreshControl, useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ProfileStackParamList } from '../../navigation/types';
import AnalyticsService, { AnalyticsSummary, TrendData, UserVisitData, TodaySummary, VisitorAnalyticsResponse } from '../../services/AnalyticsService';
import { getAdminNotificationAnalytics, TokenAnalytics, BroadcastAnalytics } from '../../services/AdminNotificationAnalytics';
import { ResponsiveSkeleton } from '../../components/SkeletonLoader';

type AdminDashboardScreenProps = NativeStackScreenProps<ProfileStackParamList, 'AdminDashboard'>;

/* ── Dev log wrapper ──────────────────────────────────────────────── */
const devLog = (..._args: any[]) => { if (__DEV__) { /* logging disabled for production safety */ } }

/* ── Helpers ───────────────────────────────────────────────────────── */
const escapeCsvValue = (v: string | number) => {
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
};

const fmt = (n: number) => {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
};

const fmtDuration = (s: number): string => {
  const safeSeconds = Number.isFinite(s) && s >= 0 ? s : 0;
  if (safeSeconds < 60) return `${Math.round(safeSeconds)}s`;
  const m = Math.floor(safeSeconds / 60);
  if (m < 60) return `${m}m ${Math.round(safeSeconds % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

const dir = (val: number, ref: number): { arrow: string; pct: string; color: string } | null => {
  if (ref === 0) return null;
  const diff = val - ref;
  const pct = Math.abs(Math.round((diff / ref) * 100));
  if (diff > 0) return { arrow: '↑', pct: `${pct}%`, color: '#4CAF50' };
  if (diff < 0) return { arrow: '↓', pct: `${pct}%`, color: '#FF6B6B' };
  return { arrow: '→', pct: '0%', color: '#888' };
};

/* ── Bar Chart Component ──────────────────────────────────────────── */
interface BarItem { label: string; primary: number; secondary?: number }

const BarChart: React.FC<{ data: BarItem[]; height?: number; barWidth?: number; stacked?: boolean; color?: string; secondaryColor?: string }> = ({
  data, height = 100, barWidth: bw, stacked, color = '#00D4FF', secondaryColor = '#888',
}) => {
  if (!data.length) return null;
  const max = Math.max(...data.map(d => stacked ? (d.primary + (d.secondary || 0)) : d.primary), 1);
  const winW = Dimensions.get('window').width - 64;
  const barW = bw ?? Math.max(Math.min(winW / data.length - 6, 40), 20);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: height + 40, gap: 4 }}>
      {data.map((item, i) => {
        const h1 = (item.primary / max) * height;
        const h2 = stacked && item.secondary ? (item.secondary / max) * height : 0;
        return (
          <View key={i} style={{ width: barW, alignItems: 'center' }}>
            {item.secondary != null && !stacked && <Text style={{ color: '#666', fontSize: 9, marginBottom: 1 }}>{item.secondary}</Text>}
            <View style={{ width: barW, height, justifyContent: 'flex-end', alignItems: 'center' }}>
              <View style={{ width: barW - 4, height: Math.max(h1, 2), backgroundColor: color, borderRadius: 3 }} />
              {stacked && item.secondary ? <View style={{ width: barW - 4, height: Math.max(h2, 2), backgroundColor: secondaryColor, borderRadius: 3, marginTop: 1 }} /> : null}
            </View>
            <Text style={{ color: '#666', fontSize: 9, marginTop: 2, textAlign: 'center' }} numberOfLines={1}>{item.label}</Text>
            <Text style={{ color: '#FFF', fontSize: 9, fontWeight: '700' }}>{item.primary}</Text>
          </View>
        );
      })}
    </View>
  );
};

/* ── Cache + deduplication layer ─────────────────────────────────── */
const cache = new Map<string, { data: any; ts: number }>();
const inflight = new Map<string, Promise<any>>();

function cacheGet<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  return entry.data as T;
}

function cacheSet(key: string, data: any) { cache.set(key, { data, ts: Date.now() }); }

function cacheValid(key: string, ttlMs = 30000): boolean {
  const entry = cache.get(key);
  return !!entry && (Date.now() - entry.ts) < ttlMs;
}

async function dedupedFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  if (inflight.has(key)) return inflight.get(key) as Promise<T>;
  const p = fetcher().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ── Main Screen ───────────────────────────────────────────────────── */
const AdminDashboardScreen: React.FC<AdminDashboardScreenProps> = () => {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [todaySummary, setTodaySummary] = useState<TodaySummary | null>(null);
  const [yesterdaySummary, setYesterdaySummary] = useState<TodaySummary | null>(null);
  const [trendData, setTrendData] = useState<TrendData[]>([]);
  const [prevTrendData, setPrevTrendData] = useState<TrendData[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'visitors' | 'notifications' | 'tokens'>('overview');
  const [selectedPeriod, setSelectedPeriod] = useState<'day' | 'week' | 'month' | 'year' | 'decade'>('day');
  const [expandedCountry, setExpandedCountry] = useState<string | null>(null);
  useEffect(() => { setExpandedCountry(null); }, [selectedPeriod]);
  const [frequentVisitors, setFrequentVisitors] = useState<UserVisitData[]>([]);
  const [notificationData, setNotificationData] = useState<BroadcastAnalytics | null>(null);
  const [tokenSummary, setTokenSummary] = useState<TokenAnalytics | null>(null);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [granularLoading, setGranularLoading] = useState(false);

  // Granular visitor state (kept for period display)
  const [hourlyVisitors, setHourlyVisitors] = useState<any[]>([]);
  const [dailyVisitors, setDailyVisitors] = useState<any[]>([]);
  const [weeklyVisitors, setWeeklyVisitors] = useState<any[]>([]);
  const [monthlyVisitors, setMonthlyVisitors] = useState<any[]>([]);
  const [yearlyVisitors, setYearlyVisitors] = useState<any[]>([]);
  const [visitorTotals, setVisitorTotals] = useState<VisitorAnalyticsResponse['totals'] | null>(null);
  const [countriesByPeriod, setCountriesByPeriod] = useState<Partial<Record<VisitorAnalyticsResponse['period'], VisitorAnalyticsResponse['countries']>>>({});
  const [granularError, setGranularError] = useState<string | null>(null);

  const [topReferrer] = useState('Direct / None');
  const [topDevice] = useState('Mobile');
  const { width: windowWidth } = useWindowDimensions();
  const isDesktopLayout = windowWidth >= 768;

  /* ── Consolidated data loader with cache + dedupe ────────────────── */
  const loadTab = useCallback(async (tab: string, period: string, force = false) => {
    const overviewKey = `overview_${period}`;
    const granularKey = `granular_${period}`;
    const freqKey = 'frequent_visitors';
    const notifKey = 'notifications';
    const tokenKey = 'tokens';

    // Overview data — stale-while-revalidate
    if (tab === 'overview' || tab === 'all') {
      if (!force && cacheValid(overviewKey, 30000)) {
        // Use cached data, skip refresh
      } else if (!inflight.has(overviewKey)) {
        dedupedFetch(overviewKey, async () => {
          setLoading(true);
          try {
            const trendPeriod = period === 'day' ? 'daily' : period === 'week' ? 'weekly' : 'yearly';
            const limit = period === 'day' ? 14 : period === 'week' ? 12 : period === 'month' ? 12 : period === 'year' ? 12 : 10;
            const [todayData, summaryData, trends] = await Promise.all([
              AnalyticsService.getTodaySummary(),
              AnalyticsService.getAnalyticsSummary(),
              AnalyticsService.getTrendData(trendPeriod as any, limit),
            ]);
            setTodaySummary(todayData);
            setSummary(summaryData);
            setTrendData(trends);
            const mid = Math.floor(trends.length / 2);
            setPrevTrendData(trends.slice(0, mid));
            setLastUpdated(new Date());
            cacheSet(overviewKey, { todayData, summaryData, trends });
          } finally { setLoading(false); setRefreshing(false); }
        });
      }
      // Show cached overview data immediately
      const cached = cacheGet<{ todayData: any; summaryData: any; trends: any[] }>(overviewKey);
      if (cached && !todaySummary) {
        setTodaySummary(cached.todayData);
        setSummary(cached.summaryData);
        setTrendData(cached.trends);
      }
    }

    // Visitors (granular) — stale-while-revalidate
    if (tab === 'visitors' || tab === 'all') {
      setGranularError(null);
      if (!force && cacheValid(granularKey, 30000)) {
        // Use cache
      } else if (!inflight.has(granularKey)) {
        dedupedFetch(granularKey, async () => {
          setGranularLoading(true);
          setGranularError(null);
          try {
            const visitor = await AnalyticsService.getVisitorAnalytics(period as VisitorAnalyticsResponse['period']);
            let h: any[] | null = null, d: any[] | null = null, w: any[] | null = null, m: any[] | null = null, y: any[] | null = null;
            if (period === 'day') h = visitor.buckets.map((bucket, hour) => ({ hour, sessions: bucket.sessions, newUsers: bucket.newVisitors, returningUsers: bucket.returningVisitors }));
            else if (period === 'week') d = visitor.buckets.map((bucket, day) => ({ day, dayName: bucket.key, sessions: bucket.sessions, newUsers: bucket.newVisitors, returningUsers: bucket.returningVisitors }));
            else if (period === 'month') w = visitor.buckets.map((bucket, week) => ({ week, weekLabel: bucket.key, sessions: bucket.sessions, newUsers: bucket.newVisitors, returningUsers: bucket.returningVisitors }));
            else if (period === 'year') m = visitor.buckets.map((bucket, month) => ({ month, monthName: bucket.key, sessions: bucket.sessions, newUsers: bucket.newVisitors, returningUsers: bucket.returningVisitors }));
            else y = visitor.buckets.map((bucket) => ({ year: Number(bucket.key), yearLabel: bucket.key, sessions: bucket.sessions, newUsers: bucket.newVisitors, returningUsers: bucket.returningVisitors }));
            if (h) setHourlyVisitors(h);
            if (d) setDailyVisitors(d);
            if (w) setWeeklyVisitors(w);
            if (m) setMonthlyVisitors(m);
            if (y) setYearlyVisitors(y);
            setVisitorTotals(visitor.totals);
            setCountriesByPeriod(current => ({ ...current, [period]: visitor.countries || [] }));
            cacheSet(granularKey, { h, d, w, m, y, totals: visitor.totals, countries: visitor.countries || [] });
          } catch (error) {
            console.error('Admin analytics: failed to load visitor period', { period, error });
            setGranularError('Visitor data could not be loaded for this period. Try refreshing.');
            if (period === 'day') setHourlyVisitors([]);
            else if (period === 'week') setDailyVisitors([]);
            else if (period === 'month') setWeeklyVisitors([]);
            else if (period === 'year') setMonthlyVisitors([]);
            else setYearlyVisitors([]);
          } finally { setGranularLoading(false); }
        });
      }
      const cachedG = cacheGet<{ h: any[] | null; d: any[] | null; w: any[] | null; m: any[] | null; y: any[] | null; totals?: VisitorAnalyticsResponse['totals']; countries?: VisitorAnalyticsResponse['countries'] }>(granularKey);
      if (cachedG) {
        if (cachedG.h) setHourlyVisitors(cachedG.h);
        if (cachedG.d) setDailyVisitors(cachedG.d);
        if (cachedG.w) setWeeklyVisitors(cachedG.w);
        if (cachedG.m) setMonthlyVisitors(cachedG.m);
        if (cachedG.y) setYearlyVisitors(cachedG.y);
        if (cachedG.totals) setVisitorTotals(cachedG.totals);
        if (cachedG.countries) setCountriesByPeriod(current => ({ ...current, [period]: cachedG.countries }));
      }

      // Frequent visitors (lightweight, always fresh)
      if (!force && cacheValid(freqKey, 60000)) {
        const f = cacheGet<UserVisitData[]>(freqKey);
        if (f) setFrequentVisitors(f);
      } else if (!inflight.has(freqKey)) {
        dedupedFetch(freqKey, async () => {
          const f = await AnalyticsService.getFrequentVisitorsToday().catch(() => []);
          setFrequentVisitors(f);
          cacheSet(freqKey, f);
        });
      }
    }

    // Notifications
    if (tab === 'notifications' || tab === 'all') {
      if (!inflight.has(notifKey)) {
        dedupedFetch(notifKey, async () => {
          try {
            const result = await getAdminNotificationAnalytics<BroadcastAnalytics>('notifications');
            setNotificationData(result); setNotificationError(null);
          } catch (error) { setNotificationData(null); setNotificationError(error instanceof Error ? error.message : 'Unable to load notifications.'); }
        });
      }
    }

    // Tokens
    if (tab === 'tokens' || tab === 'all') {
      if (!inflight.has(tokenKey)) {
        dedupedFetch(tokenKey, async () => {
          try {
            const result = await getAdminNotificationAnalytics<TokenAnalytics>('tokens');
            setTokenSummary(result); setTokenError(null);
          } catch (error) { setTokenSummary(null); setTokenError(error instanceof Error ? error.message : 'Unable to load tokens.'); }
        });
      }
    }
  }, []);

  /* ── Single consolidated effect ──────────────────────────────────── */
  useEffect(() => {
    loadTab(activeTab, selectedPeriod);
  }, [activeTab, selectedPeriod, loadTab]);

  // Pull-to-refresh forces reload of current tab
  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    loadTab(activeTab, selectedPeriod, true).finally(() => setRefreshing(false));
  }, [activeTab, selectedPeriod, loadTab]);

  // Pre-warm visitor cache when on overview tab (idle)
  useEffect(() => {
    if (activeTab === 'overview') {
      const id = setTimeout(() => loadTab('visitors', selectedPeriod), 2000);
      return () => clearTimeout(id);
    }
  }, [activeTab, selectedPeriod, loadTab]);

  /* ── Visitors helpers ────────────────────────────────────────────── */
  const visitorRows = useMemo(() => {
    if (selectedPeriod === 'day') return hourlyVisitors.map((h: any) => ({ bucket: `${String(h.hour).padStart(2, '0')}:00`, sessions: h.sessions, newUsers: h.newUsers, returning: h.returningUsers }));
    if (selectedPeriod === 'week') return dailyVisitors.map((d: any) => ({ bucket: d.dayName, sessions: d.sessions, newUsers: d.newUsers, returning: d.returningUsers }));
    if (selectedPeriod === 'month') return weeklyVisitors.map((w: any) => ({ bucket: w.weekLabel, sessions: w.sessions, newUsers: w.newUsers, returning: w.returningUsers }));
    if (selectedPeriod === 'year') return monthlyVisitors.map((m: any) => ({ bucket: m.monthName, sessions: m.sessions, newUsers: m.newUsers, returning: m.returningUsers }));
    return yearlyVisitors.map((y: any) => ({ bucket: y.yearLabel, sessions: y.sessions, newUsers: y.newUsers, returning: y.returningUsers }));
  }, [selectedPeriod, hourlyVisitors, dailyVisitors, weeklyVisitors, monthlyVisitors, yearlyVisitors]);

  const visitorTotal = useMemo(() => visitorRows.reduce((s, r) => s + r.sessions, 0), [visitorRows]);
  const hasVisitorData = useMemo(() => visitorRows.some((r) => r.sessions > 0 || r.newUsers > 0 || r.returning > 0), [visitorRows]);

  const exportCsv = () => {
    const csv = [['period', 'bucket', 'sessions', 'new_visitors', 'returning_visitors'] as string[],
      ...visitorRows.map(r => [selectedPeriod, r.bucket, r.sessions, r.newUsers, r.returning].map(escapeCsvValue)),
    ].map(row => row.join(',')).join('\n');
    if (typeof document === 'undefined') return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `visitors-${selectedPeriod}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  /* ── Chart data helpers ──────────────────────────────────────────── */
  const visitorChartData = useMemo(() => {
    const rows = visitorRows.map((row) => ({
      label: row.bucket,
      sessions: row.sessions,
      newUsers: row.newUsers,
      returning: row.returning,
    }));
    return {
      sessions: rows.map((row) => ({ label: row.label, primary: row.sessions })),
      newUsers: rows.map((row) => ({ label: row.label, primary: row.newUsers })),
      returning: rows.map((row) => ({ label: row.label, primary: row.returning })),
    };
  }, [visitorRows]);

  const trendBars = useMemo((): BarItem[] => trendData.map(d => ({
    label: new Date(d.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    primary: d.totalSessions,
    secondary: d.authenticatedSessions,
  })), [trendData]);

  const prevTrendBars = useMemo((): BarItem[] => prevTrendData.map(d => ({
    label: new Date(d.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    primary: d.totalSessions,
  })), [prevTrendData]);

  const notificationBarData = useMemo((): BarItem[] =>
    (notificationData?.daily || []).map(d => ({ label: d.date.slice(5), primary: d.count })), [notificationData]);

  const tokenBarData = useMemo((): BarItem[] =>
    (tokenSummary?.daily || []).map(d => ({ label: d.date.slice(5), primary: d.count })), [tokenSummary]);

  /* ── Metric card component ────────────────────────────────────────── */
  const MetricCard: React.FC<{ icon: string; iconColor: string; value: string | number; label: string; delta?: { arrow: string; pct: string; color: string } | null }> = ({
    icon, iconColor, value, label, delta,
  }) => (
    <View style={st.metricCard}>
      <Ionicons name={icon as any} size={22} color={iconColor} />
      <Text style={st.metricValue}>{typeof value === 'number' ? fmt(value) : value}</Text>
      <Text style={st.metricLabel}>{label}</Text>
      {delta && <Text style={[st.deltaArrow, { color: delta.color }]}>{delta.arrow} {delta.pct}</Text>}
    </View>
  );

  /* ── Loading ─────────────────────────────────────────────────────── */
  if (loading) {
    return <ResponsiveSkeleton variant="dashboard" />;
  }

  return (
    <View style={st.container}>
      {/* ── Header ──────────────────────────────────────────────────── */}
      <View style={st.header}>
        <View>
          <Text style={st.headerTitle}>Analytics</Text>
          {lastUpdated && <Text style={st.headerSub}>Updated {lastUpdated.toLocaleTimeString()}</Text>}
        </View>
        <TouchableOpacity onPress={handleRefresh} style={st.refreshBtn}>
          <Ionicons name="refresh" size={22} color="#00D4FF" />
        </TouchableOpacity>
      </View>

      {/* ── Tabs ────────────────────────────────────────────────────── */}
      <View style={st.tabRow}>
        {(['overview', 'visitors', 'notifications', 'tokens'] as const).map(tab => (
          <TouchableOpacity key={tab} style={[st.tab, activeTab === tab && st.tabActive]} onPress={() => setActiveTab(tab)}>
            <Ionicons name={tab === 'overview' ? 'speedometer-outline' : tab === 'visitors' ? 'people-outline' : tab === 'notifications' ? 'notifications-outline' : 'key-outline'} size={18} color={activeTab === tab ? '#00D4FF' : '#666'} />
            <Text style={[st.tabText, activeTab === tab && st.tabTextActive]}>{tab.charAt(0).toUpperCase() + tab.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#00D4FF" />} contentContainerStyle={{ paddingBottom: 40 }}>
        {/* ── TAB: Overview ─────────────────────────────────────────── */}
        {activeTab === 'overview' && (
          <View style={st.pad}>
            {/* Today's Activity */}
            <View style={st.card}>
              <View style={st.cardHeader}><Ionicons name="today-outline" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Today's Activity</Text></View>
              <View style={st.metricGrid}>
                <MetricCard icon="pulse" iconColor="#00D4FF" value={todaySummary?.totalSessions || 0} label="Sessions"
                  delta={yesterdaySummary ? dir(todaySummary?.totalSessions || 0, yesterdaySummary.totalSessions) : null} />
                <MetricCard icon="person-add" iconColor="#4CAF50" value={todaySummary?.totalNewUsers || 0} label="New Users"
                  delta={yesterdaySummary ? dir(todaySummary?.totalNewUsers || 0, yesterdaySummary.totalNewUsers) : null} />
                <MetricCard icon="repeat" iconColor="#FF00FF" value={todaySummary?.totalReturningUsers || 0} label="Returning"
                  delta={yesterdaySummary ? dir(todaySummary?.totalReturningUsers || 0, yesterdaySummary.totalReturningUsers) : null} />
                <MetricCard icon="time" iconColor="#FFD700" value={fmtDuration(todaySummary?.averageDuration || 0)} label="Avg Duration" />
              </View>
            </View>

            {/* All-Time Stats */}
            <View style={st.card}>
              <View style={st.cardHeader}><Ionicons name="stats-chart" size={20} color="#00D4FF" /><Text style={st.cardTitle}>All-Time Statistics</Text></View>
              <View style={st.metricGrid}>
                <MetricCard icon="pulse-outline" iconColor="#00D4FF" value={summary?.totalSessions || 0} label="Total Sessions" />
                <MetricCard icon="people-outline" iconColor="#FF00FF" value={summary?.totalUniqueUsers || 0} label="Unique Users" />
                <MetricCard icon="person-add-outline" iconColor="#4CAF50" value={summary?.totalNewUsers || 0} label="Total New Users" />
                <MetricCard icon="arrow-up" iconColor="#FFD700" value={summary?.totalUniqueUsers || 0} label="Unique Users" />
              </View>
            </View>

            {/* Sessions Trend */}
            {trendBars.length > 0 && (
              <View style={st.card}>
                <View style={st.cardHeader}><Ionicons name="trending-up" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Sessions Trend</Text></View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <BarChart data={trendBars} stacked height={120} color="#00D4FF" secondaryColor="#FF00FF" barWidth={36} />
                </ScrollView>
                {/* Previous period mini-chart */}
                {prevTrendBars.length > 0 && (
                  <View style={{ marginTop: 8 }}>
                    <Text style={{ color: '#666', fontSize: 11, marginBottom: 4 }}>Prior Period</Text>
                    <BarChart data={prevTrendBars} height={60} barWidth={24} color="#444" />
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        {/* ── TAB: Visitors ─────────────────────────────────────────── */}
        {activeTab === 'visitors' && (
          <View style={st.pad}>
            {/* Period Selector */}
            <View style={st.periodRow}>
              {(['day', 'week', 'month', 'year', 'decade'] as const).map(p => (
                <TouchableOpacity key={p} style={[st.periodChip, selectedPeriod === p && st.periodChipActive]} onPress={() => setSelectedPeriod(p)}>
                  <Text style={[st.periodChipText, selectedPeriod === p && st.periodChipTextActive]}>{p}</Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity onPress={exportCsv} style={st.exportBtn}><Ionicons name="download-outline" size={18} color="#666" /></TouchableOpacity>
            </View>

            {granularLoading ? <ActivityIndicator color="#00D4FF" style={{ marginVertical: 20 }} /> : (
              <>
                {/* Summary */}
                <View style={st.card}>
                  <View style={st.cardHeader}><Ionicons name="people-outline" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Visitor Summary</Text></View>
                  <View style={st.metricGrid}>
                    <MetricCard icon="pulse" iconColor="#00D4FF" value={visitorTotals?.sessions ?? visitorTotal} label="Total Sessions" />
                    <MetricCard icon="people-outline" iconColor="#FFD700" value={visitorTotals?.uniqueVisitors ?? 0} label="Unique Visitors" />
                    <MetricCard icon="person-add" iconColor="#4CAF50" value={visitorTotals?.newVisitors ?? 0} label="New Visitors" />
                    <MetricCard icon="repeat" iconColor="#FF00FF" value={visitorTotals?.returningVisitors ?? 0} label="Returning" />
                  </View>

                  {/* Breakdown: Referrer & Device */}
                  <View style={st.breakdownRow}>
                    <View style={st.breakdownCard}><Text style={st.breakdownLabel}>Top Referrer</Text><Text style={st.breakdownValue}>{topReferrer}</Text></View>
                    <View style={st.breakdownCard}><Text style={st.breakdownLabel}>Top Device</Text><Text style={st.breakdownValue}>{topDevice}</Text></View>
                  </View>
                </View>

                {/* Visitor charts */}
                {granularError ? (
                  <View style={st.emptyVisitorCard}>
                    <Ionicons name="alert-circle-outline" size={24} color="#FFB020" />
                    <Text style={st.emptyVisitorText}>{granularError}</Text>
                  </View>
                ) : !hasVisitorData ? (
                  <View style={st.emptyVisitorCard}>
                    <Ionicons name="bar-chart-outline" size={24} color="#666" />
                    <Text style={st.emptyVisitorText}>No visitor data for this period</Text>
                  </View>
                ) : (
                  <View style={st.card}>
                    <View style={st.cardHeader}><Ionicons name="bar-chart" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Visitor Trend</Text></View>
                    <Text style={st.breakdownLabel}>Each chart bucket is deduplicated independently. Period totals above are deduplicated for the whole selected period.</Text>
                    {visitorTotals?.unidentifiedSessions ? <Text style={[st.breakdownLabel, { color: '#FFB020', marginTop: 4 }]}>{visitorTotals.unidentifiedSessions} legacy session(s) have no usable visitor identity.</Text> : null}
                    <View style={[st.visitorChartsRow, !isDesktopLayout && st.visitorChartsColumn]}>
                      <View style={[st.visitorChartPanel, isDesktopLayout && st.visitorChartPanelDesktop]}>
                        <Text style={[st.visitorChartTitle, { color: '#00D4FF' }]}>Sessions</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                          <BarChart data={visitorChartData.sessions} height={140} color="#00D4FF" />
                        </ScrollView>
                      </View>
                      <View style={[st.visitorChartPanel, isDesktopLayout && st.visitorChartPanelDesktop]}>
                        <Text style={[st.visitorChartTitle, { color: '#4CAF50' }]}>New Visitors</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                          <BarChart data={visitorChartData.newUsers} height={140} color="#4CAF50" />
                        </ScrollView>
                      </View>
                      <View style={[st.visitorChartPanel, isDesktopLayout && st.visitorChartPanelDesktop]}>
                        <Text style={[st.visitorChartTitle, { color: '#FF00FF' }]}>Returning Visitors</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                          <BarChart data={visitorChartData.returning} height={140} color="#FF00FF" />
                        </ScrollView>
                      </View>
                    </View>
                  </View>
                )}

                {/* Table */}
                {hasVisitorData && visitorRows.length > 0 && (
                  <View style={st.card}>
                    <View style={st.cardHeader}><Ionicons name="list" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Detail</Text></View>
                    <View style={st.tableHeader}>
                      <Text style={[st.thText, { flex: 1 }]}>Period</Text>
                      <Text style={[st.thText, { width: 70, textAlign: 'center' }]}>Sessions</Text>
                      <Text style={[st.thText, { width: 60, textAlign: 'center' }]}>New</Text>
                      <Text style={[st.thText, { width: 60, textAlign: 'center' }]}>Return</Text>
                    </View>
                    {visitorRows.map((r, i) => (
                      <View key={i} style={[st.tableRow, i % 2 === 1 && { backgroundColor: 'rgba(255,255,255,0.02)' }]}>
                        <Text style={[st.tdText, { flex: 1 }]}>{r.bucket}</Text>
                        <Text style={[st.tdText, { width: 70, textAlign: 'center', fontWeight: '700' }]}>{r.sessions}</Text>
                        <Text style={[st.tdText, { width: 60, textAlign: 'center', color: '#4CAF50' }]}>{r.newUsers}</Text>
                        <Text style={[st.tdText, { width: 60, textAlign: 'center', color: '#FF00FF' }]}>{r.returning}</Text>
                      </View>
                    ))}
                  </View>
                )}

                <View style={st.countryCard}>
                  <View style={st.cardHeader}><Ionicons name="earth-outline" size={21} color="#52E6FF" /><View><Text style={st.cardTitle}>Visitors by country</Text><Text style={st.countrySubtitle}>Unique visitors · latest detected location</Text></View></View>
                  {granularError ? <Text style={st.emptyVisitorText}>{granularError}</Text> : !countriesByPeriod[selectedPeriod] ? <Text style={st.emptyVisitorText}>Loading country data…</Text> : countriesByPeriod[selectedPeriod]!.length === 0 ? <Text style={st.emptyVisitorText}>No identified visitors in this period.</Text> : countriesByPeriod[selectedPeriod]!.map((country) => {
                    const total = countriesByPeriod[selectedPeriod]!.reduce((sum, item) => sum + item.visitors, 0);
                    const percentage = total ? (country.visitors / total) * 100 : 0;
                    let name = country.countryCode || 'Unknown';
                    if (country.countryCode) { try { name = new Intl.DisplayNames(['en'], { type: 'region' }).of(country.countryCode) || country.countryCode; } catch {} }
                    const key = country.countryCode || 'unknown';
                    const expanded = expandedCountry === key;
                    return <View key={key} style={st.countryRow}>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${name}, ${country.visitors} visitors, show cities`} accessibilityState={{ expanded }} onPress={() => setExpandedCountry(expanded ? null : key)}>
                        <View style={st.countryLabels}><Text style={st.countryName}>{name}{country.countryCode ? `  ·  ${country.countryCode}` : ''}</Text><Text style={st.countryCount}>{fmt(country.visitors)}  <Text style={st.countryPercent}>{Math.round(percentage)}%</Text>  <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color="#79b8c6" /></Text></View>
                        <View style={st.countryTrack}><View style={[st.countryFill, { width: `${percentage}%` }]} /></View>
                      </TouchableOpacity>
                      {expanded && <View style={st.cityPanel}>
                        {(country.cities || [{ city: null, visitors: country.visitors }]).map((city) => {
                          const share = country.visitors ? city.visitors / country.visitors * 100 : 0;
                          return <View key={city.city || '__unknown'} style={st.cityRow}><View style={st.countryLabels}><Text style={st.cityName}>{city.city || 'Unknown city'}</Text><Text style={st.countryPercent}>{fmt(city.visitors)} · {Math.round(share)}%</Text></View><View style={st.cityTrack}><View style={[st.cityFill, { width: `${share}%` }]} /></View></View>;
                        })}
                        <Text style={st.countrySubtitle}>City is an approximate IP location.</Text>
                      </View>}
                    </View>;
                  })}
                  <Text style={st.countrySubtitle}>Unknown includes visitors whose country was not recorded.</Text>
                </View>
                {/* Frequent Visitors */}
                {frequentVisitors.length > 0 && (
                  <View style={st.card}>
                    <View style={st.cardHeader}><Ionicons name="star" size={20} color="#FFD700" /><Text style={st.cardTitle}>Frequent Visitors Today</Text></View>
                    {frequentVisitors.slice(0, 10).map((v, i) => (
                      <View key={i} style={st.frequentRow}>
                        <Text style={{ color: '#FFF', fontSize: 13, flex: 1 }}>{v.uniqueVisitorId?.slice(0, 12) || v.userId?.slice(0, 12) || `Visitor ${i + 1}`}</Text>
                        <Text style={{ color: '#FFD700', fontSize: 12, fontWeight: '700' }}>{v.visitCount} visits</Text>
                      </View>
                    ))}
                  </View>
                )}
              </>
            )}
          </View>
        )}

        {/* ── TAB: Notifications ────────────────────────────────────── */}
        {activeTab === 'notifications' && (
          <View style={st.pad}>
            {notificationError ? (
              <Text style={{ color: '#FF6B6B' }}>{notificationError}</Text>
            ) : !notificationData ? (
              <Text style={{ color: '#999' }}>Loading notification analytics…</Text>
            ) : notificationData.broadcasts === 0 ? (
              <View style={{ padding: 40, alignItems: 'center' }}>
                <Ionicons name="notifications-off-outline" size={48} color="#333" />
                <Text style={{ color: '#666', marginTop: 12 }}>No event-summary broadcasts in the last 7 days</Text>
              </View>
            ) : (
              <>
                <View style={st.card}>
                  <View style={st.cardHeader}><Ionicons name="notifications-outline" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Event Broadcasts · Last 7 Days</Text></View>
                  <View style={st.metricGrid}>
                    <MetricCard icon="people" iconColor="#00D4FF" value={notificationData.withDeliveryData ? notificationData.targeted : 'Unavailable'} label="Targeted tokens" />
                    <MetricCard icon="checkmark-circle" iconColor="#4CAF50" value={notificationData.withDeliveryData ? notificationData.accepted : 'Unavailable'} label="Accepted by FCM" />
                    <MetricCard icon="close-circle" iconColor="#FF6B6B" value={notificationData.withDeliveryData ? notificationData.failed : 'Unavailable'} label="Failed" />
                    <MetricCard icon="remove-circle" iconColor="#FF6B6B" value={notificationData.withDeliveryData ? notificationData.invalid : 'Unavailable'} label="Invalid tokens" />
                    <MetricCard icon="eye" iconColor="#FFD700" value={notificationData.recordedOpens ?? 'Unavailable'} label="In-app opens" />
                  </View>
                  <Text style={{ color: '#999', marginTop: 10 }}>FCM acceptance does not guarantee display. In-app opens count opted-in installations from when tracking was enabled; system-tray opens and earlier history are not counted. Delivery data available for {notificationData.withDeliveryData} of {notificationData.broadcasts} broadcasts. Timezone: Africa/Kampala.</Text>
                </View>

                {notificationData.withDeliveryData > 0 && notificationBarData.length > 0 && (
                  <View style={st.card}>
                    <View style={st.cardHeader}><Ionicons name="bar-chart" size={20} color="#00D4FF" /><Text style={st.cardTitle}>FCM Acceptances by Day</Text></View>
                    <BarChart data={notificationBarData} height={100} color="#00D4FF" />
                  </View>
                )}
              </>
            )}
          </View>
        )}

        {/* ── TAB: Access Tokens ────────────────────────────────────── */}
        {activeTab === 'tokens' && (
          <View style={st.pad}>
            {tokenError ? <Text style={{ color: '#FF6B6B' }}>{tokenError}</Text> : !tokenSummary ? <Text style={{ color: '#999' }}>Loading token analytics…</Text> : <>
            <View style={st.card}>
              <View style={st.cardHeader}><Ionicons name="key-outline" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Token Summary</Text></View>
              <View style={st.metricGrid}>
                <MetricCard icon="key" iconColor="#00D4FF" value={tokenSummary.total} label="Total Tokens" />
                <MetricCard icon="checkmark-circle" iconColor="#4CAF50" value={tokenSummary.active} label="Active" />
                <MetricCard icon="remove-circle" iconColor="#FF6B6B" value={tokenSummary.inactive} label="Inactive" />
                <MetricCard icon="person" iconColor="#FFD700" value={tokenSummary.authenticated} label="Authenticated" />
                <MetricCard icon="people" iconColor="#00D4FF" value={tokenSummary.guest} label="Guest" />
              </View>
              <Text style={{ color: '#999', marginTop: 10 }}>Unknown status: {tokenSummary.unknownStatus} · Unknown authentication: {tokenSummary.unknownAuth} · Missing registration date: {tokenSummary.missingSubscriptionDates}</Text>
            </View>

            {tokenBarData.length > 0 && (
              <View style={st.card}>
                <View style={st.cardHeader}><Ionicons name="trending-up" size={20} color="#00D4FF" /><Text style={st.cardTitle}>Daily Token Creation</Text></View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <BarChart data={tokenBarData} height={120} barWidth={36} color="#FFD700" />
                </ScrollView>
              </View>
            )}
            </>}
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const st = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0f' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0a0a0f' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  headerTitle: { fontSize: 26, fontWeight: '800', color: '#FFF', letterSpacing: -0.5 },
  headerSub: { fontSize: 11, color: '#666', marginTop: 2 },
  refreshBtn: { padding: 8 },
  tabRow: { flexDirection: 'row', paddingHorizontal: 16, gap: 4, marginBottom: 12, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 10, paddingHorizontal: 10, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabActive: { borderBottomColor: '#00D4FF' },
  tabText: { color: '#666', fontSize: 12, fontWeight: '600' },
  tabTextActive: { color: '#00D4FF' },
  pad: { paddingHorizontal: 16, paddingTop: 4 },
  card: { backgroundColor: '#13131a', borderRadius: 14, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  cardTitle: { color: '#FFF', fontSize: 15, fontWeight: '700' },
  metricGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metricCard: { flex: 1, minWidth: 80, backgroundColor: '#1a1a2e', borderRadius: 10, padding: 10, alignItems: 'center', gap: 2, borderWidth: 1, borderColor: 'rgba(255,255,255,0.04)' },
  metricValue: { color: '#FFF', fontSize: 18, fontWeight: '800' },
  metricLabel: { color: '#888', fontSize: 11, textAlign: 'center' },
  deltaArrow: { fontSize: 11, fontWeight: '700' },
  periodRow: { flexDirection: 'row', gap: 6, marginBottom: 12, alignItems: 'center' },
  periodChip: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: 20, backgroundColor: '#13131a', borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)' },
  periodChipActive: { backgroundColor: 'rgba(0,212,255,0.12)', borderColor: '#00D4FF' },
  periodChipText: { color: '#666', fontSize: 12, fontWeight: '600', textTransform: 'capitalize' },
  periodChipTextActive: { color: '#00D4FF' },
  exportBtn: { padding: 6, marginLeft: 'auto' },
  breakdownRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  breakdownCard: { flex: 1, backgroundColor: '#1a1a2e', borderRadius: 8, padding: 10, alignItems: 'center' },
  visitorChartsRow: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
  visitorChartsColumn: { flexDirection: 'column' },
  visitorChartPanel: { backgroundColor: '#1a1a2e', borderRadius: 10, padding: 10, overflow: 'hidden' },
  visitorChartPanelDesktop: { flex: 1, minWidth: 0 },
  visitorChartTitle: { fontSize: 12, fontWeight: '700', marginBottom: 6 },
  emptyVisitorCard: { backgroundColor: '#13131a', borderRadius: 14, padding: 28, marginBottom: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', alignItems: 'center', gap: 8 },
  emptyVisitorText: { color: '#888', fontSize: 13, textAlign: 'center' },
  breakdownLabel: { color: '#666', fontSize: 11 },
  breakdownValue: { color: '#FFF', fontSize: 13, fontWeight: '700', marginTop: 2 },
  tableHeader: { flexDirection: 'row', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' },
  thText: { color: '#666', fontSize: 11, fontWeight: '700' },
  tableRow: { flexDirection: 'row', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.04)' },
  tdText: { color: '#CCC', fontSize: 12 },
  frequentRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.04)' },
  countryCard: { backgroundColor: '#111a29', borderRadius: 14, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: 'rgba(82,230,255,0.22)' },
  countrySubtitle: { color: '#8498aa', fontSize: 11, marginTop: 4 },
  countryRow: { marginBottom: 14 },
  countryLabels: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 7 },
  countryName: { color: '#eaf7ff', fontSize: 13, fontWeight: '600', flexShrink: 1 },
  countryCount: { color: '#fff', fontSize: 13, fontWeight: '700' },
  countryPercent: { color: '#79b8c6', fontSize: 11, fontWeight: '500' },
  countryTrack: { height: 6, borderRadius: 4, backgroundColor: '#253444', overflow: 'hidden' },
  countryFill: { height: 6, borderRadius: 4, backgroundColor: '#39d6ee' },
  cityPanel: { marginTop: 10, padding: 12, backgroundColor: '#101523', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(82,230,255,0.1)' },
  cityRow: { marginBottom: 10 },
  cityName: { color: '#cfdfed', fontSize: 12, flexShrink: 1 },
  cityTrack: { height: 4, borderRadius: 4, backgroundColor: '#253444', overflow: 'hidden' },
  cityFill: { height: 4, borderRadius: 4, backgroundColor: '#7caafa' },
});

export default AdminDashboardScreen;
