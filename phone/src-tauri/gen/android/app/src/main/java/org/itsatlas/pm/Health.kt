// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.pm

import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.AggregateRecordsGroupedByPeriodResponse
import android.health.connect.AggregateRecordsRequest
import android.health.connect.AggregateRecordsResponse
import android.health.connect.HealthConnectException
import android.health.connect.HealthConnectManager
import android.health.connect.LocalTimeRangeFilter
import android.health.connect.ReadRecordsRequestUsingFilters
import android.health.connect.ReadRecordsResponse
import android.health.connect.TimeInstantRangeFilter
import android.health.connect.changelog.ChangeLogTokenRequest
import android.health.connect.changelog.ChangeLogTokenResponse
import android.health.connect.changelog.ChangeLogsRequest
import android.health.connect.changelog.ChangeLogsResponse
import android.health.connect.datatypes.AggregationType
import android.health.connect.datatypes.BodyFatRecord
import android.health.connect.datatypes.DataOrigin
import android.health.connect.datatypes.DistanceRecord
import android.health.connect.datatypes.ExerciseSessionRecord
import android.health.connect.datatypes.ExerciseSessionType
import android.health.connect.datatypes.HeartRateVariabilityRmssdRecord
import android.health.connect.datatypes.InstantRecord
import android.health.connect.datatypes.IntervalRecord
import android.health.connect.datatypes.OxygenSaturationRecord
import android.health.connect.datatypes.Record
import android.health.connect.datatypes.RespiratoryRateRecord
import android.health.connect.datatypes.RestingHeartRateRecord
import android.health.connect.datatypes.SkinTemperatureRecord
import android.health.connect.datatypes.SleepSessionRecord
import android.health.connect.datatypes.StepsRecord
import android.health.connect.datatypes.TotalCaloriesBurnedRecord
import android.health.connect.datatypes.Vo2MaxRecord
import android.health.connect.datatypes.WeightRecord
import android.health.connect.datatypes.units.Length
import android.os.Build
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.Period
import java.time.ZoneOffset
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reads what the phone's Health Connect holds, as the engine asks for it, page by page. PM writes nothing
 * there. Part of Android from 14 on; on an older phone PM has no health data of its own.
 *
 * Everything here waits for Android's answer: never on the main thread.
 */
object Health {
  /** Health Connect's own page of what PM may read. */
  const val SETTINGS = HealthConnectManager.ACTION_MANAGE_HEALTH_PERMISSIONS

  /** What PM has record by record. */
  @get:RequiresApi(34)
  private val KINDS
    get() =
      mapOf("sleep" to SleepSessionRecord::class.java, "workout" to ExerciseSessionRecord::class.java)

  /** What PM has one figure of for a day. Where Health Connect adds it up itself, a watch and the phone aren't
   *  counted twice; what it has no sum of is an average of what was measured (`measured`). */
  @get:RequiresApi(34)
  private val FIGURES: Map<String, Class<out Record>>
    get() =
      mapOf(
        "steps" to StepsRecord::class.java,
        "distance" to DistanceRecord::class.java,
        "energy" to TotalCaloriesBurnedRecord::class.java,
        "weight" to WeightRecord::class.java,
        "resting" to RestingHeartRateRecord::class.java,
        "variability" to HeartRateVariabilityRmssdRecord::class.java,
        "breathing" to RespiratoryRateRecord::class.java,
        "oxygen" to OxygenSaturationRecord::class.java,
        "fat" to BodyFatRecord::class.java,
        "vo2" to Vo2MaxRecord::class.java,
      ) + if (Build.VERSION.SDK_INT >= 35) mapOf("skin" to SkinTemperatureRecord::class.java) else mapOf()

  /** Measured mostly asleep: what comes in the evening belongs to the day that the night ends on. */
  private val ASLEEP = setOf("variability", "breathing", "oxygen", "skin")
  private const val EVENING = 6L // hours before midnight

  private val READS =
    mapOf(
      "steps" to "android.permission.health.READ_STEPS",
      "distance" to "android.permission.health.READ_DISTANCE",
      "sleep" to "android.permission.health.READ_SLEEP",
      "workout" to "android.permission.health.READ_EXERCISE",
      "weight" to "android.permission.health.READ_WEIGHT",
      "resting" to "android.permission.health.READ_RESTING_HEART_RATE",
      "energy" to "android.permission.health.READ_TOTAL_CALORIES_BURNED",
      "variability" to "android.permission.health.READ_HEART_RATE_VARIABILITY",
      "breathing" to "android.permission.health.READ_RESPIRATORY_RATE",
      "oxygen" to "android.permission.health.READ_OXYGEN_SATURATION",
      "skin" to "android.permission.health.READ_SKIN_TEMPERATURE",
      "fat" to "android.permission.health.READ_BODY_FAT",
      "vo2" to "android.permission.health.READ_VO2_MAX",
      "history" to "android.permission.health.READ_HEALTH_DATA_HISTORY",
    )

  /** What PM may read, by PM's own names. Null where the phone has no Health Connect of Android's own. */
  fun allowed(context: Context): JSONArray? {
    if (Build.VERSION.SDK_INT < 34) return null
    if (context.getSystemService(HealthConnectManager::class.java) == null) return null
    return JSONArray(
      READS.filterValues {
          context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
        }
        .keys
    )
  }

  /** One question of the engine's (src-tauri/src/phone/health.rs). */
  fun ask(context: Context, what: JSONObject): JSONObject {
    if (Build.VERSION.SDK_INT < 34) throw IllegalStateException("This phone has no Health Connect.")
    val health = context.getSystemService(HealthConnectManager::class.java)
    return when (val which = what.getString("what")) {
      "allowed" -> JSONObject().put("allowed", allowed(context) ?: JSONObject.NULL)
      "token" -> token(health, context)
      "changes" -> changes(health, what.getString("token"))
      "distance_of" ->
        distance(
          health,
          Instant.ofEpochSecond(what.getLong("start")),
          Instant.ofEpochSecond(what.getLong("end")),
          what.getString("app"),
        )
      in FIGURES ->
        days(health, which, LocalDate.parse(what.getString("from")), LocalDate.parse(what.getString("to")))
      else ->
        page(
          health,
          KINDS.getValue(which),
          Instant.ofEpochSecond(what.getLong("from")),
          what.optLong("page", -1),
        )
    }
  }

  private fun <T> wait(call: (OutcomeReceiver<T, HealthConnectException>) -> Unit): T {
    val answer = CompletableFuture<T>()
    call(
      object : OutcomeReceiver<T, HealthConnectException> {
        override fun onResult(result: T) {
          answer.complete(result)
        }

        override fun onError(error: HealthConnectException) {
          answer.completeExceptionally(error)
        }
      }
    )
    try {
      return answer.get(60, TimeUnit.SECONDS)
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    }
  }

  @RequiresApi(34)
  private fun <T : Record> page(
    health: HealthConnectManager,
    kind: Class<T>,
    from: Instant,
    after: Long,
  ): JSONObject {
    val ask =
      ReadRecordsRequestUsingFilters.Builder(kind)
        .setTimeRangeFilter(TimeInstantRangeFilter.Builder().setStartTime(from).build())
        .setPageSize(500)
    // Android refuses an order together with a page.
    if (after >= 0) ask.setPageToken(after) else ask.setAscending(true)
    val got = wait<ReadRecordsResponse<T>> { health.readRecords(ask.build(), Runnable::run, it) }
    return JSONObject()
      .put("records", JSONArray(got.records.mapNotNull(::told)))
      .put("page", got.nextPageToken)
  }

  /** A figure for each of these days, the last one not in it. Days without one are left out. */
  @RequiresApi(34)
  private fun days(
    health: HealthConnectManager,
    figure: String,
    from: LocalDate,
    to: LocalDate,
  ): JSONObject {
    val range =
      LocalTimeRangeFilter.Builder()
        .setStartTime(from.atStartOfDay())
        .setEndTime(to.atStartOfDay())
        .build()
    val out = JSONArray()
    fun <T> each(type: AggregationType<T>, plain: (T) -> Double) {
      val ask = AggregateRecordsRequest.Builder<T>(range).addAggregationType(type).build()
      val got =
        wait<List<AggregateRecordsGroupedByPeriodResponse<T>>> {
          health.aggregateGroupByPeriod(ask, Period.ofDays(1), Runnable::run, it)
        }
      for (day in got) {
        val value = day.get(type) ?: continue
        // For energy, Health Connect makes up a day of rest where nothing was measured, for thirty years back.
        if (day.getDataOrigins(type).isEmpty()) continue
        val name = day.startTime.toLocalDate().toString()
        out.put(JSONObject().put("day", name).put("value", plain(value)))
      }
    }
    when (figure) {
      "steps" -> each(StepsRecord.STEPS_COUNT_TOTAL) { it.toDouble() }
      "distance" -> each(DistanceRecord.DISTANCE_TOTAL) { it.inMeters }
      "weight" -> each(WeightRecord.WEIGHT_AVG) { it.inGrams / 1000 }
      "resting" -> each(RestingHeartRateRecord.BPM_AVG) { it.toDouble() }
      // In calories, a thousandth of what a label calls one.
      "energy" -> each(TotalCaloriesBurnedRecord.ENERGY_TOTAL) { it.inCalories / 1000 }
      else -> return measured(health, figure, from, to)
    }
    return JSONObject().put("days", out)
  }

  /** The same for what Health Connect has no sum of: the average of each day's own. */
  @RequiresApi(34)
  private fun measured(
    health: HealthConnectManager,
    figure: String,
    from: LocalDate,
    to: LocalDate,
  ): JSONObject {
    val early = if (figure in ASLEEP) EVENING else 0
    val range =
      LocalTimeRangeFilter.Builder()
        .setStartTime(from.atStartOfDay().minusHours(early))
        .setEndTime(to.atStartOfDay().minusHours(early))
        .build()
    val all = sortedMapOf<LocalDate, MutableList<Double>>()
    var after = -1L
    do {
      val ask =
        ReadRecordsRequestUsingFilters.Builder(FIGURES.getValue(figure))
          .setTimeRangeFilter(range)
          .setPageSize(5000)
      if (after >= 0) ask.setPageToken(after) else ask.setAscending(true)
      val got =
        wait<ReadRecordsResponse<out Record>> {
          @Suppress("UNCHECKED_CAST")
          health.readRecords(
            ask.build() as ReadRecordsRequestUsingFilters<Record>,
            Runnable::run,
            it as OutcomeReceiver<ReadRecordsResponse<Record>, HealthConnectException>,
          )
        }
      for (record in got.records) {
        val value = value(record) ?: continue
        val (at, offset) =
          when (record) {
            is InstantRecord -> record.time to record.zoneOffset
            is IntervalRecord -> record.startTime to record.startZoneOffset
            else -> continue
          }
        val day = at.atOffset(offset ?: ZoneOffset.UTC).plusHours(early).toLocalDate()
        if (day >= from && day < to) all.getOrPut(day) { mutableListOf() }.add(value)
      }
      val next = got.nextPageToken
      val more = next >= 0 && next != after
      after = next
    } while (more)
    val out = JSONArray()
    for ((day, values) in all) {
      out.put(JSONObject().put("day", day.toString()).put("value", values.average()))
    }
    return JSONObject().put("days", out)
  }

  /** One measurement, in the unit PM keeps. Null for what says no figure of its own. */
  @RequiresApi(34)
  private fun value(record: Record): Double? =
    when {
      record is HeartRateVariabilityRmssdRecord -> record.heartRateVariabilityMillis
      record is RespiratoryRateRecord -> record.rate
      record is OxygenSaturationRecord -> record.percentage.value
      record is BodyFatRecord -> record.percentage.value
      record is Vo2MaxRecord -> record.vo2MillilitersPerMinuteKilogram
      // The night's own base and how far each measurement lay from it. Without the base it is no temperature.
      Build.VERSION.SDK_INT >= 35 && record is SkinTemperatureRecord ->
        record.baseline?.let { base ->
          val off = record.deltas.map { it.delta.inCelsius }
          base.inCelsius + if (off.isEmpty()) 0.0 else off.average()
        }
      else -> null
    }

  /** How far somebody came in a workout, by the app that wrote it. */
  @RequiresApi(34)
  private fun distance(
    health: HealthConnectManager,
    start: Instant,
    end: Instant,
    app: String,
  ): JSONObject {
    val ask =
      AggregateRecordsRequest.Builder<Length>(
          TimeInstantRangeFilter.Builder().setStartTime(start).setEndTime(end).build()
        )
        .addAggregationType(DistanceRecord.DISTANCE_TOTAL)
        .addDataOriginsFilter(DataOrigin.Builder().setPackageName(app).build())
        .build()
    val got = wait<AggregateRecordsResponse<Length>> { health.aggregate(ask, Runnable::run, it) }
    return JSONObject().put("metres", got.get(DistanceRecord.DISTANCE_TOTAL)?.inMeters ?: 0.0)
  }

  /** Where to go on from: `changes` then tells what happened since. Android forgets it after 30 days. */
  @RequiresApi(34)
  private fun token(health: HealthConnectManager, context: Context): JSONObject {
    val ask = ChangeLogTokenRequest.Builder()
    for ((name, kind) in KINDS + FIGURES) {
      if (context.checkSelfPermission(READS.getValue(name)) == PackageManager.PERMISSION_GRANTED) {
        ask.addRecordType(kind)
      }
    }
    val got = wait<ChangeLogTokenResponse> { health.getChangeLogToken(ask.build(), Runnable::run, it) }
    return JSONObject().put("token", got.token)
  }

  @RequiresApi(34)
  private fun changes(health: HealthConnectManager, token: String): JSONObject {
    val ask = ChangeLogsRequest.Builder(token).setPageSize(500).build()
    val got =
      try {
        wait<ChangeLogsResponse> { health.getChangeLogs(ask, Runnable::run, it) }
      } catch (e: HealthConnectException) {
        // Too old, or what PM may read has changed: everything is read anew.
        if (e.errorCode == HealthConnectException.ERROR_INVALID_ARGUMENT) {
          return JSONObject().put("expired", true)
        }
        throw e
      }
    // The days whose figures have to be asked for again: from the first one that a change touches.
    val first =
      got.upsertedRecords
        .mapNotNull {
          when (it) {
            is SleepSessionRecord,
            is ExerciseSessionRecord -> null
            is IntervalRecord -> it.startTime.atOffset(it.startZoneOffset)
            is InstantRecord -> it.time.atOffset(it.zoneOffset)
            else -> null
          }?.toLocalDate()
        }
        .minOrNull()
    return JSONObject()
      .put("records", JSONArray(got.upsertedRecords.mapNotNull(::told)))
      .put("gone", JSONArray(got.deletedLogs.map { it.deletedRecordId }))
      .put("first", first?.toString() ?: JSONObject.NULL)
      .put("token", got.nextChangesToken)
      .put("more", got.hasMorePages())
  }

  /** The workouts' names, from Android's own list of them: "RUNNING" for 33. */
  private val workouts by lazy {
    val start = "EXERCISE_SESSION_TYPE_"
    ExerciseSessionType::class
      .java
      .fields
      .filter { it.name.startsWith(start) }
      .associate { it.getInt(null) to it.name.removePrefix(start).lowercase() }
  }

  /** A sleep or a workout. The words of it (notes), its route and its pulse stay where they are. */
  @RequiresApi(34)
  private fun told(record: Record): JSONObject? {
    if (record !is IntervalRecord) return null
    val out =
      JSONObject()
        .put("id", record.metadata.id)
        .put("changed", record.metadata.lastModifiedTime.epochSecond)
        .put("app", record.metadata.dataOrigin.packageName ?: "")
        .put("start", record.startTime.epochSecond)
        .put("end", record.endTime.epochSecond)
    when (record) {
      is SleepSessionRecord -> {
        val stages =
          record.stages.map {
            JSONArray().put(it.type).put(Duration.between(it.startTime, it.endTime).seconds)
          }
        out.put("offset", record.endZoneOffset.totalSeconds / 60).put("stages", JSONArray(stages))
      }
      is ExerciseSessionRecord ->
        out
          .put("offset", record.startZoneOffset.totalSeconds / 60)
          .put("sport", workouts[record.exerciseType] ?: "unknown")
          .put("title", record.title?.toString() ?: "")
      else -> return null
    }
    return out
  }
}
