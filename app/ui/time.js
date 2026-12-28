// Says when something happened the way a friend would.
function friendlyTime(iso, now = new Date()) {
  const then = new Date(iso)
  const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000)
  const night = then.getHours() >= 18
  if (days <= 0) {
    const minutes = Math.floor((now - then) / 60_000)
    if (minutes < 5) return 'Just now'
    return night ? 'Tonight' : then.getHours() < 12 && now.getHours() >= 12 ? 'This morning' : 'Today'
  }
  if (days === 1) return night ? 'Last night' : 'Yesterday'
  if (days < 7) return then.toLocaleDateString('en-US', { weekday: 'long' })
  return then.toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(then.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}
if (typeof module !== 'undefined') module.exports = { friendlyTime }
