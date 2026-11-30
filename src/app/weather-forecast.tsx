import { router } from 'expo-router';
import { useState } from 'react';
import { backOrReplace } from '@/features/settings/settings-back';
import { usePlannerData } from '@/hooks/use-planner-data';
import { useHomeForecast } from '@/features/weather/home-forecast-row';
import { resolveWeatherMunicipality, type WeatherRegionCandidate } from '@/features/weather/municipality-search';
import { useSelectedForecast } from '@/features/weather/use-selected-forecast';
import { WeatherForecastScreen } from '@/features/weather/weather-forecast-screen';

export default function WeatherForecastRoute() {
  const { database, snapshot } = usePlannerData({ personal: true });
  const forecast = useHomeForecast(database, snapshot, 'detail');
  const [selection, setSelection] = useState<WeatherRegionCandidate | null>(null);
  const homeRegion = resolveWeatherMunicipality(snapshot?.settings.weatherLocation);
  const other = selection?.id === homeRegion?.id ? null : selection;
  const preview = useSelectedForecast(database, other ?? homeRegion, !other);
  return <WeatherForecastScreen cache={preview.cache ?? (other ? null : forecast.cache)} now={Math.max(forecast.now, preview.now)}
    region={other?.label ?? homeRegion?.label ?? ''} loading={preview.loading || !snapshot}
    onRegionChange={setSelection} onBack={() => backOrReplace(router, '/')} />;
}
