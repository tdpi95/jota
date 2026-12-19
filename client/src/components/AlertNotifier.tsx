import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { startAlertNotifications } from '../lib/alertNotifications';

/** Renders nothing: shows alerts as browser notifications while the app is
 * open (see lib/alertNotifications.ts). */
export default function AlertNotifier() {
  const navigate = useNavigate();
  useEffect(() => startAlertNotifications((path) => navigate(path)), [navigate]);
  return null;
}
