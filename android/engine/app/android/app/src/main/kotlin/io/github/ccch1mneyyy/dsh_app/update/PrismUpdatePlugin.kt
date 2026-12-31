package io.github.ccch1mneyyy.dsh_app.update

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.content.FileProvider
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Only a foreground activity may hand a verified download to Android's confirmation UI. */
class PrismUpdatePlugin : FlutterPlugin, ActivityAware, MethodChannel.MethodCallHandler {
    private lateinit var context: Context
    private lateinit var installer: ApkInstaller
    private lateinit var channel: MethodChannel
    private lateinit var storage: MethodChannel
    private var activity: Activity? = null
    private val main = Handler(Looper.getMainLooper())
    private var worker = Executors.newSingleThreadExecutor()

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        installer = ApkInstaller(context)
        if (worker.isShutdown) worker = Executors.newSingleThreadExecutor()
        channel = MethodChannel(binding.binaryMessenger, "prism/update")
        channel.setMethodCallHandler(this)
        // The workshop still queries freeBytes on the old channel.
        storage = MethodChannel(binding.binaryMessenger, "dsh/update")
        storage.setMethodCallHandler { call, result ->
            if (call.method == "info") result.success(installer.info()) else result.notImplemented()
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel.setMethodCallHandler(null)
        storage.setMethodCallHandler(null)
        activity = null
        worker.shutdown()
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) { activity = binding.activity }
    override fun onDetachedFromActivity() { activity = null }
    override fun onDetachedFromActivityForConfigChanges() = onDetachedFromActivity()
    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)

    private fun foreground() = activity?.takeIf { !it.isFinishing && !it.isDestroyed && it.hasWindowFocus() }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "info" -> result.success(installer.info())
            "settings" -> result.success(foreground()?.let { installer.openInstallPermission(it) } == true)
            "verify", "open" -> {
                val host = foreground()
                val open = call.method == "open"
                val owner = channel
                worker.execute {
                    val apk = runCatching { verified(call, open) }.getOrNull()
                    main.post {
                        if (channel !== owner || worker.isShutdown) return@post
                        result.success(when {
                            apk == null -> "invalid"
                            !open -> "verified"
                            host == null || foreground() !== host -> "unavailable"
                            else -> runCatching { showInstaller(host, apk) }.getOrDefault("unavailable")
                        })
                    }
                }
            }
            else -> result.notImplemented()
        }
    }

    private fun verified(call: MethodCall, recheckDigest: Boolean): File? {
        val digest = call.argument<String>("sha256") ?: return null
        val build = call.argument<Int>("build")?.toLong() ?: return null
        val version = call.argument<String>("version") ?: return null
        val size = call.argument<Int>("size")?.toLong() ?: return null
        if (!digest.matches(Regex("[0-9a-f]{64}")) || size !in 1..(1L shl 30)) return null
        val apk = File(context.cacheDir.canonicalFile, "updates/prism/$digest.apk")
        if (!apk.isFile || apk.canonicalFile != apk || apk.length() != size) return null
        if (recheckDigest) {
            // The user can defer installation or leave to grant permission.
            val hash = MessageDigest.getInstance("SHA-256")
            apk.inputStream().use { input ->
                val buffer = ByteArray(128 * 1024)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    hash.update(buffer, 0, n)
                }
            }
            if (hash.digest().joinToString("") { "%02x".format(it) } != digest) return null
        }
        return apk.takeIf { matchesPrismUpdate(installer.info(), installer.inspect(apk), version, build) }
    }

    private fun showInstaller(host: Activity, apk: File): String {
        if (!installer.canRequestInstalls()) return "permission"
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", apk)
        host.startActivity(Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        return "opened"
    }
}

internal fun matchesPrismUpdate(
    app: Map<String, Any?>, info: Map<String, Any?>, version: String, build: Long,
): Boolean {
    val installed = app["versionCode"] as? Long ?: return false
    return app["abi"] == "arm64" && build > installed &&
        info["valid"] == true && info["packageName"] == "com.shenqivip.prism_engine" &&
        info["samePackage"] == true && info["signatureMatches"] == true &&
        info["versionName"] == version && info["versionCode"] == build
}
