const LOCATION_WEATHER_KEY = 'wanzi:v1:location-weather';

function isLocationWeatherEnabled(platform = wx) {
  try { return platform.getStorageSync(LOCATION_WEATHER_KEY) === true; } catch (error) { return false; }
}

function setLocationWeatherEnabled(enabled, platform = wx) {
  try {
    if (enabled) platform.setStorageSync(LOCATION_WEATHER_KEY, true);
    else platform.removeStorageSync(LOCATION_WEATHER_KEY);
  } catch (error) {}
}

module.exports = { LOCATION_WEATHER_KEY, isLocationWeatherEnabled, setLocationWeatherEnabled };
