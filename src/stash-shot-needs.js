'use strict';

/** Only unfinished task/hideout demands count; an ordinary demand permits any copy. */
function requiresFirOnly(taskNeeds, hideoutNeeds) {
  const pending = [...(taskNeeds || []), ...(hideoutNeeds || [])]
    .filter(need => Number(need?.count) > 0);
  return pending.length > 0 && pending.every(need => need.fir === true || need.foundInRaid === true);
}

module.exports = { requiresFirOnly };
