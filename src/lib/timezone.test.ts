import assert from "node:assert/strict";
import test from "node:test";
import {
  addCalendarDays,
  getLocalDayBounds,
  getWeekdayForDate,
  getZonedDateTimeParts,
  localDateTimeToUtc
} from "./timezone.js";

test("interpreta horário de Recife como horário local do prestador", () => {
  const instant = localDateTimeToUtc("2026-12-03", "09:30", "America/Recife");
  assert.equal(instant?.toISOString(), "2026-12-03T12:30:00.000Z");
  assert.equal(getZonedDateTimeParts(instant!, "America/Recife").time, "09:30");
});

test("calcula dia da semana pela data civil, sem depender do fuso do servidor", () => {
  assert.equal(getWeekdayForDate("2026-12-06"), 0);
  assert.equal(getWeekdayForDate("2026-12-07"), 1);
});

test("converte corretamente um horário de Nova York no horário padrão", () => {
  const instant = localDateTimeToUtc("2026-01-15", "09:00", "America/New_York");
  assert.equal(instant?.toISOString(), "2026-01-15T14:00:00.000Z");
});

test("rejeita horário local inexistente na entrada do horário de verão", () => {
  assert.equal(localDateTimeToUtc("2026-03-08", "02:30", "America/New_York"), null);
});

test("escolhe deterministicamente a primeira ocorrência de horário ambíguo", () => {
  const instant = localDateTimeToUtc("2026-11-01", "01:30", "America/New_York");
  assert.equal(instant?.toISOString(), "2026-11-01T05:30:00.000Z");
});

test("limites do dia local respeitam dias de 23 e 25 horas na mudança de horário", () => {
  const spring = getLocalDayBounds("2026-03-08", "America/New_York");
  const autumn = getLocalDayBounds("2026-11-01", "America/New_York");
  assert.equal((spring!.end.getTime() - spring!.start.getTime()) / 3_600_000, 23);
  assert.equal((autumn!.end.getTime() - autumn!.start.getTime()) / 3_600_000, 25);
});

test("mantém a data civil do prestador perto da meia-noite UTC", () => {
  const instant = new Date("2026-12-22T01:30:00.000Z");
  assert.equal(getZonedDateTimeParts(instant, "America/Recife").date, "2026-12-21");
  assert.equal(getZonedDateTimeParts(instant, "America/Recife").time, "22:30");
});

test("avança e retrocede dias civis sem depender do fuso do servidor", () => {
  assert.equal(addCalendarDays("2026-12-01", -1), "2026-11-30");
  assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
});
