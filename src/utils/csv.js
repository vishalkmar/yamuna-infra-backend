// Safe CSV cell for admin exports.
//  • Formula injection: a value starting with = + - @ TAB or CR would run as a
//    formula in Excel/Sheets (e.g. =HYPERLINK(...)), so it is prefixed with '
//    — except plain numbers like -500, which stay numbers.
//  • Quoting: any " , CR or LF is quoted (a bare CR could start a new row).
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

module.exports = { csvCell };
