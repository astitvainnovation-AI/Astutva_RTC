package com.yarortc

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener

class YaroRtcAudioModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext),
    LifecycleEventListener,
    PermissionListener {

    companion object {
        const val NAME = "YaroRtcAudioManager"
        private const val REQ_CODE_RECORD_AUDIO = 9421
    }

    private val audioManager: AudioManager =
        reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val connectivityManager: ConnectivityManager =
        reactContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    private var permissionPromise: Promise? = null
    private var focusRequest: AudioFocusRequest? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var deviceCallback: AudioDeviceCallback? = null
    private var sessionActive = false

    private val focusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        val params = Arguments.createMap().apply {
            putInt("focusChange", focusChange)
        }
        emitEvent("YaroRtcAudioFocusChanged", params)
    }

    init {
        reactContext.addLifecycleEventListener(this)
    }

    override fun getName(): String = NAME

    private fun emitEvent(eventName: String, params: com.facebook.react.bridge.WritableMap) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    @ReactMethod
    fun ensureMicrophonePermission(promise: Promise) {
        val granted = ContextCompat.checkSelfPermission(
            reactContext,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (granted) {
            promise.resolve(true)
            return
        }

        val activity = reactContext.currentActivity as? PermissionAwareActivity
        if (activity == null) {
            promise.resolve(false)
            return
        }

        permissionPromise = promise
        activity.requestPermissions(
            arrayOf(Manifest.permission.RECORD_AUDIO),
            REQ_CODE_RECORD_AUDIO,
            this
        )
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray
    ): Boolean {
        if (requestCode != REQ_CODE_RECORD_AUDIO) return false
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        permissionPromise?.resolve(granted)
        permissionPromise = null
        return true
    }

    @ReactMethod
    fun startAudioSession(defaultRoute: String, promise: Promise) {
        try {
            if (!sessionActive) {
                requestAudioFocus()
                audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                registerCallbacks()
                sessionActive = true
            }
            applyRoute(defaultRoute)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("YARO_AUDIO_START_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun stopAudioSession(promise: Promise) {
        try {
            cleanupSession()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("YARO_AUDIO_STOP_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun setAudioRoute(route: String, promise: Promise) {
        try {
            val applied = applyRoute(route)
            promise.resolve(applied)
        } catch (e: Exception) {
            promise.reject("YARO_AUDIO_ROUTE_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun getAvailableAudioRoutes(promise: Promise) {
        val routes = Arguments.createArray()
        routes.pushString("earpiece")
        routes.pushString("speaker")
        val devices = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val hasBt = devices.any {
            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
        }
        if (hasBt) {
            routes.pushString("bluetooth")
        }
        promise.resolve(routes)
    }

    private fun requestAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(focusChangeListener)
                .build()
            focusRequest = req
            audioManager.requestAudioFocus(req)
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                focusChangeListener,
                AudioManager.STREAM_VOICE_CALL,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            )
        }
    }

    private fun abandonAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            focusRequest = null
        } else {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(focusChangeListener)
        }
    }

    private fun applyRoute(route: String): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val targetType = when (route) {
                "bluetooth" -> AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                "speaker" -> AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                else -> AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
            }
            val device = audioManager.availableCommunicationDevices.firstOrNull {
                it.type == targetType
            }
            if (device != null && audioManager.setCommunicationDevice(device)) {
                return route
            }
            if (route == "bluetooth") {
                val earpiece = audioManager.availableCommunicationDevices.firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                }
                if (earpiece != null) audioManager.setCommunicationDevice(earpiece)
                return "earpiece"
            }
        }

        @Suppress("DEPRECATION")
        when (route) {
            "bluetooth" -> {
                audioManager.isSpeakerphoneOn = false
                audioManager.startBluetoothSco()
                audioManager.isBluetoothScoOn = true
                return "bluetooth"
            }
            "speaker" -> {
                audioManager.isBluetoothScoOn = false
                audioManager.stopBluetoothSco()
                audioManager.isSpeakerphoneOn = true
                return "speaker"
            }
            else -> {
                audioManager.isBluetoothScoOn = false
                audioManager.stopBluetoothSco()
                audioManager.isSpeakerphoneOn = false
                return "earpiece"
            }
        }
    }

    private fun registerCallbacks() {
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val caps = connectivityManager.getNetworkCapabilities(network)
                val netType = when {
                    caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "wifi"
                    caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "cellular"
                    else -> "other"
                }
                val params = Arguments.createMap().apply {
                    putBoolean("connected", true)
                    putString("type", netType)
                }
                emitEvent("YaroRtcNetworkChanged", params)
            }

            override fun onLost(network: Network) {
                val params = Arguments.createMap().apply {
                    putBoolean("connected", false)
                    putString("type", "none")
                }
                emitEvent("YaroRtcNetworkChanged", params)
            }
        }
        networkCallback = cb
        connectivityManager.registerNetworkCallback(NetworkRequest.Builder().build(), cb)

        val devCb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                val hasBt = addedDevices.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                if (hasBt) {
                    val params = Arguments.createMap().apply { putString("route", "bluetooth") }
                    emitEvent("YaroRtcAudioRouteChanged", params)
                }
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                val removedBt = removedDevices.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                if (removedBt) {
                    val params = Arguments.createMap().apply { putString("route", "earpiece") }
                    emitEvent("YaroRtcAudioRouteChanged", params)
                }
            }
        }
        deviceCallback = devCb
        audioManager.registerAudioDeviceCallback(devCb, null)
    }

    private fun cleanupSession() {
        if (!sessionActive) return
        sessionActive = false
        networkCallback?.let {
            try { connectivityManager.unregisterNetworkCallback(it) } catch (_: Exception) {}
        }
        networkCallback = null
        deviceCallback?.let { audioManager.unregisterAudioDeviceCallback(it) }
        deviceCallback = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audioManager.isBluetoothScoOn = false
            @Suppress("DEPRECATION")
            audioManager.stopBluetoothSco()
            @Suppress("DEPRECATION")
            audioManager.isSpeakerphoneOn = false
        }
        audioManager.mode = AudioManager.MODE_NORMAL
        abandonAudioFocus()
    }

    override fun onHostResume() {
        val params = Arguments.createMap().apply { putString("state", "foreground") }
        emitEvent("YaroRtcLifecycleChanged", params)
    }

    override fun onHostPause() {
        val params = Arguments.createMap().apply { putString("state", "background") }
        emitEvent("YaroRtcLifecycleChanged", params)
    }

    override fun onHostDestroy() {
        cleanupSession()
    }

    override fun invalidate() {
        cleanupSession()
        super.invalidate()
    }
}
