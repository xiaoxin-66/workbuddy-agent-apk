package com.workbuddy2api.panel.util

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager

/**
 * 悬浮窗保活。
 *
 * 锁屏冻结按「应用是否可见」判定：前台服务、wakelock 都可能不豁免，但挂着一个
 * 真正的悬浮窗（SYSTEM_ALERT_WINDOW）时，系统会把应用算作正在显示，从而降低被冻结
 * 的概率。这里挂一个 1×1 的透明、不可触摸窗口：用户看不到也点不到，只起
 * 「这个应用在显示」的作用。没有权限时什么都不做，不会弹任何提示。
 */
object OverlayKeepalive {
    private const val TAG = "WbOverlay"

    private val main = Handler(Looper.getMainLooper())
    private var view: View? = null

    /** 是否已获得「显示在其他应用上层」权限。 */
    fun canDraw(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    /** 跳到系统的「显示在其他应用上层」开关页（本应用会排在列表里）。 */
    fun request(context: Context) {
        val direct = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (runCatching { context.startActivity(direct) }.isSuccess) return
        runCatching {
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        }
    }

    /**
     * 有权限就挂上透明悬浮窗，没权限就撤掉。
     * 返回当前是否处于已挂载状态。可在任意线程调用。
     */
    fun sync(context: Context): Boolean {
        val app = context.applicationContext
        if (canDraw(app)) {
            ensure(app)
            return true
        }
        hide(app)
        return false
    }

    /** 撤掉透明悬浮窗（用户关闭权限、网关停止时调用）。 */
    fun hide(context: Context) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { hide(context) }
            return
        }
        val v = view ?: return
        view = null
        val wm = context.applicationContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        runCatching { wm?.removeView(v) }
    }

    private fun ensure(app: Context) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { ensure(app) }
            return
        }
        if (view != null) return
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as? WindowManager ?: return
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val params = WindowManager.LayoutParams(
            1,
            1,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 0
            y = 0
            alpha = 0f
        }
        val v = View(app).apply {
            setBackgroundColor(Color.TRANSPARENT)
            contentDescription = "Workbuddy 保活悬浮窗"
        }
        runCatching { wm.addView(v, params) }
            .onSuccess {
                view = v
                Log.i(TAG, "透明悬浮窗已挂上")
            }
            .onFailure { Log.w(TAG, "透明悬浮窗添加失败：${it.message}") }
    }
}
