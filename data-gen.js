// DER FLIGHT LOG STEP2 - PDF spike shared test-data / doc-definition builder.
// Used by spike-pdf.html (browser) and gen-test.js (Node) so both generate the same document.
// Columns mirror Form 1: date, takeoff, landing, flight time, cumulative total,
// place, summary, pilot, remarks.

var SPIKE_PILOTS = ['髙橋 一郎', '﨑田 花子', '山田 太郎', '佐藤 健二', '𠮷田 翔太'];
var SPIKE_PLACES = [
  '浜松市北区細江町 テスト飛行場',
  '静岡県磐田市 河川敷飛行エリア',
  '浜松市天竜区 山間部空撮ポイント',
  '静岡県湖西市 臨海工業地帯 上空',
  '浜松市南区 農地モニタリング圃場'
];
var SPIKE_SUMMARIES = [
  '飛行の目的：施設点検のための空撮。経路：離陸地点から北へ約500m、東へ約300mの範囲。飛行の方法：目視内飛行。',
  '飛行の目的：農地モニタリング。経路：圃場の外周を高度30mで周回。飛行の方法：目視内飛行、補助者1名を配置。',
  '飛行の目的：操縦訓練。経路：テスト飛行場内の指定エリア。飛行の方法：目視内飛行。機体型式：DJI-M4E-ENT-2026、製造番号：SN1581F5FJQ2026000123456789ABCDEF0123456789。',
  '飛行の目的：河川巡視。経路：河川敷に沿って下流方向へ約1.2km。飛行の方法：目視内飛行。',
  '飛行の目的：構造物の近接撮影。経路：対象物の周囲を高度10mから20mで移動。飛行の方法：目視内飛行、第三者の立入がないことを確認済み。'
];
var SPIKE_REMARKS_SHORT = '異常なし。';
var SPIKE_REMARKS_LONG =
  '飛行前の点検では、機体全般、プロペラ、フレーム、通信系統、推進系統、電源系統、自動制御系統、操縦装置、バッテリーのいずれにも異常はなかった。' +
  '飛行中は風がやや強く、姿勢が乱れる場面もあったが、操縦に支障はなかった。着陸後、機体各部を確認したところ、プロペラに小さな傷を発見したため、次回飛行までに交換することとした。' +
  'なお、当日の天候は晴れ、風速は最大で毎秒5メートル程度、視程は良好であった。';
var SPIKE_REMARKS_VERYLONG = SPIKE_REMARKS_LONG + SPIKE_REMARKS_LONG + SPIKE_REMARKS_LONG;

function spikePad2(n) { return (n < 10 ? '0' : '') + n; }

function spikeFmtTotal(min) {
  var h = Math.floor(min / 60);
  var m = min % 60;
  return h + '時間' + m + '分';
}

// Deterministic pseudo-random (same data on every run / every platform).
function spikeRand(seed) {
  var s = seed >>> 0;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function genSpikeRows(rowCount) {
  var rand = spikeRand(20261204);
  var rows = [];
  var totalMin = 125 * 60 + 40; // pre-existing cumulative total: 125h40m
  var baseDate = Date.UTC(2026, 3, 1); // 2026-04-01
  for (var i = 0; i < rowCount; i++) {
    var dayOffset = Math.floor(i / 2);
    var d = new Date(baseDate + dayOffset * 86400000);
    var dateStr = d.getUTCFullYear() + '/' + spikePad2(d.getUTCMonth() + 1) + '/' + spikePad2(d.getUTCDate());
    var flightMin = 12 + Math.floor(rand() * 20); // 12-31 min
    var startMin = 9 * 60 + (i % 3) * 80 + Math.floor(rand() * 20);
    var endMin = startMin + flightMin;
    var takeoff = spikePad2(Math.floor(startMin / 60)) + ':' + spikePad2(startMin % 60);
    var landing = spikePad2(Math.floor(endMin / 60)) + ':' + spikePad2(endMin % 60);
    totalMin += flightMin;
    var remark;
    if (i % 17 === 8) remark = SPIKE_REMARKS_VERYLONG;
    else if (i % 5 === 3) remark = SPIKE_REMARKS_LONG;
    else remark = SPIKE_REMARKS_SHORT;
    rows.push([
      dateStr,
      takeoff,
      landing,
      flightMin + '分',
      spikeFmtTotal(totalMin),
      SPIKE_PLACES[i % SPIKE_PLACES.length],
      SPIKE_SUMMARIES[i % SPIKE_SUMMARIES.length],
      SPIKE_PILOTS[i % SPIKE_PILOTS.length],
      remark
    ]);
  }
  return rows;
}

function buildSpikeDocDef(rowCount) {
  var headerRow = [
    '飛行年月日', '離陸', '着陸', '飛行時間', '総飛行時間',
    '飛行場所', '飛行の概要', '操縦者', '備考'
  ].map(function (t) {
    return { text: t, fillColor: '#e8edf4', alignment: 'center' };
  });
  var body = [headerRow];
  genSpikeRows(rowCount).forEach(function (r) {
    body.push(r.map(function (cell, idx) {
      var cellDef = { text: cell };
      if (idx === 0 || idx === 1 || idx === 2 || idx === 3) cellDef.alignment = 'center';
      if (idx === 4) cellDef.alignment = 'right';
      return cellDef;
    }));
  });

  return {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [28, 66, 28, 36],
    header: function (currentPage) {
      if (currentPage === 1) {
        return {
          margin: [28, 16, 28, 0],
          stack: [
            { text: '無人航空機 飛行日誌（様式1相当・スパイク検証用）', fontSize: 13 },
            { text: '登録記号：JU1234　種類・型式：回転翼航空機（マルチローター）DJI-M4E-ENT-2026　製造者：DJI　製造番号：SN1581F5FJQ2026000123456789', fontSize: 8 },
            { text: '型式認証書番号：第XXXX号　機体認証区分・番号：第二種機体認証 第XX-0000号', fontSize: 8 }
          ]
        };
      }
      return {
        margin: [28, 16, 28, 0],
        text: '飛行日誌（様式1相当）　登録記号：JU1234',
        fontSize: 9
      };
    },
    footer: function (currentPage, pageCount) {
      return {
        margin: [28, 10, 28, 0],
        text: currentPage + ' / ' + pageCount,
        alignment: 'center',
        fontSize: 8
      };
    },
    content: [
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: [52, 28, 28, 34, 50, 88, 205, 58, '*'],
          body: body
        },
        layout: {
          hLineWidth: function () { return 0.5; },
          vLineWidth: function () { return 0.5; },
          hLineColor: function () { return '#666666'; },
          vLineColor: function () { return '#666666'; },
          paddingLeft: function () { return 3; },
          paddingRight: function () { return 3; },
          paddingTop: function () { return 2; },
          paddingBottom: function () { return 2; }
        }
      }
    ],
    defaultStyle: {
      font: 'NotoSansJP',
      fontSize: 7.5,
      lineHeight: 1.15
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { genSpikeRows: genSpikeRows, buildSpikeDocDef: buildSpikeDocDef };
}
