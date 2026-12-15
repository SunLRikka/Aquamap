'use strict';
// Coordinates are projected to world units by the offline exporter, never in the UI.
/** @typedef {{kind:'sniperScav'|'cultist'|'extract'|'key'|'doll'|'task'|'other',name:string,position:{x:number,y:number,z:number},wikiFloorLayer?:string,id:string,areaPoints?:{x:number,z:number}[],description?:string,images?:string[],items?:{id:string,name:string}[],taskIds?:string[]}} Guide */
/** @param {Guide} point */
function validPoint(point) {
  return !!point?.name && !!point.id && ['sniperScav','cultist','extract','key','doll','task','other'].includes(point.kind) &&
    (point.areaPoints == null || (Array.isArray(point.areaPoints) && point.areaPoints.length >= 3 &&
      point.areaPoints.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.z)))) &&
    ['x','y','z'].every(k => Number.isFinite(point.position?.[k]));
}
module.exports = { validPoint };
