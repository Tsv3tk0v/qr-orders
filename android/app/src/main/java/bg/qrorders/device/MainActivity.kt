package bg.qrorders.device

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.app.admin.DevicePolicyManager
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.lang.ref.WeakReference
import kotlin.concurrent.thread

/**
 * Едно приложение за киоск, кухня и табло (реш. 11, 25). Само намира сървъра в мрежата, показва неговия екран
 * на цял екран, не пуска клиентите навън, тръгва след рестарт и намира сървъра наново, ако адресът му се смени.
 * Какъв е таблетът (киоск, кухня, табло) се избира на екрана от сървъра с ПИН-а на обекта.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var offline: TextView
    private var webShown = false
    private val handler = Handler(Looper.getMainLooper())
    private var cornerTaps = 0
    private var lastTap = 0L
    private var isOffline = false
    private var failures = 0
    /** Номер на текущото търсене: отговор на старо търсене се пренебрегва. */
    private var searchNo = 0
    @Volatile private var relocating = false
    private val prefs by lazy { getSharedPreferences("device", Context.MODE_PRIVATE) }
    private val savedUrl: String? get() = prefs.getString("url", null)
    /** Местният сървър, с който сме свързани. null = облак или въведен на ръка стар сървър. */
    private val serverId: String? get() = prefs.getString("serverId", null)
    private val pin: String? get() = prefs.getString("pin", null)?.ifEmpty { null }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Като начален екран Android прави нов екземпляр. Старият се затваря, иначе работят два киоска наведнъж.
        live?.get()?.takeIf { it !== this }?.retire()
        live = WeakReference(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (openLink(intent)) return
        if (savedUrl == null) showConnect() else showWeb()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openLink(intent)
    }

    /** „Свържи този таблет“ от страницата на сървъра: qrorders://connect?url=…&id=… */
    private fun openLink(intent: Intent?): Boolean {
        val u = intent?.data ?: return false
        if (u.scheme != "qrorders" || u.host != "connect") return false
        val url = u.getQueryParameter("url")?.trim()?.trimEnd('/') ?: return false
        if (url == savedUrl) { showWeb(); return true }
        // Свързан таблет се мести на друг сървър само с ПИН: връзката може да дойде от всяка страница.
        if (savedUrl != null && pin != null) { if (!webShown) showWeb(); askPin { showConnect(url) } } else showConnect(url)
        return true
    }

    // --- Автостарт след рестарт на таблета ---
    /**
     * От Android 10 приложение няма право да се отвори само от BootReceiver. Затова то става начален
     * екран (роля HOME) — системата го пуска първо при включване. Където тази роля я няма (някои
     * TV кутии), се иска разрешение „показване върху други приложения“, което маха ограничението.
     * Връща true, ако е отворен системен въпрос — тогава екранът продължава в onActivityResult.
     */
    private fun requestAutoStart(): Boolean {
        if (Build.VERSION.SDK_INT < 29) return false                       // BootReceiver стига
        val dpm = getSystemService(DevicePolicyManager::class.java)
        if (dpm != null && dpm.isDeviceOwnerApp(packageName)) return false  // „device owner“ е освободен
        val roles = getSystemService(RoleManager::class.java)
        if (roles != null && roles.isRoleAvailable(RoleManager.ROLE_HOME)) {
            setHomeEnabled(true)
            if (roles.isRoleHeld(RoleManager.ROLE_HOME)) return false
            return ask(roles.createRequestRoleIntent(RoleManager.ROLE_HOME))
        }
        if (Settings.canDrawOverlays(this)) return false
        return ask(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
    }

    private fun autoStartGranted(): Boolean {
        if (Build.VERSION.SDK_INT < 29) return true
        val roles = getSystemService(RoleManager::class.java)
        return (roles != null && roles.isRoleAvailable(RoleManager.ROLE_HOME) && roles.isRoleHeld(RoleManager.ROLE_HOME)) ||
            Settings.canDrawOverlays(this)
    }

    private fun ask(intent: Intent): Boolean =
        try { @Suppress("DEPRECATION") startActivityForResult(intent, REQ_AUTOSTART); true } catch (_: Exception) { false }

    /** „Начален екран“ е изключен, докато не потрябва: така изходът връща нормалния екран на таблета. */
    private fun setHomeEnabled(on: Boolean) = packageManager.setComponentEnabledSetting(
        ComponentName(packageName, "bg.qrorders.device.HomeAlias"),
        if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
        PackageManager.DONT_KILL_APP)

    /** Ролята е избрана: таблетът вече е на място, затова едва сега иска автостарт. */
    private fun settle() {
        if (pin == null || prefs.getBoolean("autostartAsked", false)) return
        prefs.edit().putBoolean("autostartAsked", true).apply()
        requestAutoStart()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_AUTOSTART) return
        // При смяна на началния екран системата пуска за миг стария отгоре, а и записва ролята със закъснение.
        // Чакаме да се успокои и излизаме отпред.
        kiosk.postDelayed({
            if (resultCode != RESULT_OK && !autoStartGranted()) {
                setHomeEnabled(false)
                Toast.makeText(this, R.string.autostart_declined, Toast.LENGTH_LONG).show()
            }
            if (webShown && !isFinishing) comeToFront()
        }, 2500)
    }

    /** Отделно от `handler`, който се чисти при липса на връзка. */
    private val kiosk = Handler(Looper.getMainLooper())
    private var visible = false

    private fun retire() {
        kiosk.removeCallbacksAndMessages(null)
        handler.removeCallbacksAndMessages(null)
        searchNo++
        stopKiosk()
        if (webShown) { webShown = false; drop(web) }
        finishAndRemoveTask()
    }

    override fun onDestroy() {
        kiosk.removeCallbacksAndMessages(null)
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    override fun onStart() { super.onStart(); visible = true }

    /**
     * Нещо е закрило екрана (не ние и не бутонът за изключване): таблетът сам се връща отпред.
     * Затова екранът не се „закача“ автоматично: Android пита при всяко закачане, т.е. след всеки рестарт
     * пред клиента би стоял системен въпрос.
     */
    override fun onStop() {
        super.onStop()
        visible = false
        kiosk.postDelayed(::returnIfCovered, 1500)
    }

    private fun returnIfCovered() {
        if (live?.get() !== this || visible || !webShown || pin == null || isFinishing || isDestroyed || !autoStartGranted()) return
        if (getSystemService(PowerManager::class.java)?.isInteractive == true) comeToFront()
        kiosk.postDelayed(::returnIfCovered, 5000)
    }

    private fun comeToFront() {
        try {
            startActivity(Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        } catch (_: Exception) {}
    }

    // --- Прости екрани на самото приложение ---
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun screen(build: LinearLayout.() -> Unit) {
        stopKiosk()
        webShown = false
        handler.removeCallbacksAndMessages(null)
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(32), dp(40), dp(32), dp(32)); build() }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(Color.WHITE); isFillViewport = true
            addView(FrameLayout(context).apply {
                addView(box, FrameLayout.LayoutParams(minOf(dp(620), resources.displayMetrics.widthPixels), WRAP_CONTENT, Gravity.CENTER_HORIZONTAL))
            })
        })
    }

    private fun LinearLayout.title(text: CharSequence) = addView(TextView(context).apply {
        this.text = text; textSize = 30f; setTextColor(INK); typeface = Typeface.DEFAULT_BOLD
    })
    private fun LinearLayout.note(text: CharSequence): TextView = TextView(context).apply {
        this.text = text; textSize = 18f; setTextColor(QUIET); setPadding(0, dp(12), 0, dp(12))
    }.also { addView(it) }

    private fun LinearLayout.button(text: CharSequence, main: Boolean = false, onClick: () -> Unit) = addView(Button(context).apply {
        this.text = text; isAllCaps = false; textSize = 20f; typeface = Typeface.DEFAULT_BOLD; stateListAnimator = null
        setTextColor(if (main) Color.WHITE else INK)
        background = GradientDrawable().apply { cornerRadius = dp(16).toFloat(); setColor(if (main) INK else SOFT) }
        setPadding(dp(20), dp(18), dp(20), dp(18))
        setOnClickListener { onClick() }
    }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(12) })

    /** Първо отваряне: търси сървъра сам. С `url` (от QR кода) проверява точно него. */
    private fun showConnect(url: String? = null) {
        val no = ++searchNo
        screen {
            title(getString(R.string.connect_title))
            note(getString(if (url == null) R.string.connect_searching else R.string.connect_checking))
            addView(ProgressBar(context), LinearLayout.LayoutParams(dp(56), dp(56)).apply { topMargin = dp(24); bottomMargin = dp(24) })
            button(getString(R.string.connect_manual)) { showManual() }
            button(getString(R.string.menu_android)) { openAndroidSettings() }
        }
        thread {
            val found = if (url != null) listOfNotNull(Discovery.ask(url)) else Discovery.find()
            val internal = url != null && found.isEmpty() && isInternal(url)
            runOnUiThread {
                if (no != searchNo || isFinishing) return@runOnUiThread
                when {
                    found.size == 1 -> connect(found[0].url, found[0].id)
                    found.size > 1 -> showChoice(found)
                    url != null && internal -> connect(url, null)
                    else -> showNotFound(url)
                }
            }
        }
    }

    private fun showChoice(found: List<Server>) = screen {
        title(getString(R.string.connect_many))
        found.forEach { s -> button("${s.name}\n${s.url.removePrefix("http://")}", main = true) { connect(s.url, s.id) } }
        button(getString(R.string.connect_again)) { showConnect() }
    }

    private fun showNotFound(url: String?) {
        screen {
            title(getString(R.string.connect_none))
            note(getString(R.string.connect_help))
            val own = Discovery.ownAddresses()
            note(if (own.isEmpty()) getString(R.string.connect_no_wifi) else getString(R.string.connect_own, own.joinToString(", ")))
            button(getString(R.string.connect_again), main = true) { showConnect(url) }
            button(getString(R.string.menu_android)) { openAndroidSettings() }
            button(getString(R.string.connect_manual)) { showManual() }
        }
        // Компютърът може още да тръгва: пробва пак сам.
        handler.postDelayed({ if (!isFinishing) showConnect(url) }, 20_000)
    }

    /** Ръчно въвеждане: облачен сървър или мрежа, в която намирането не минава. */
    private fun showManual() {
        searchNo++
        screen {
            title(getString(R.string.connect_manual))
            note(getString(R.string.manual_url))
            val url = EditText(context).apply { inputType = InputType.TYPE_TEXT_VARIATION_URI; setText(savedUrl ?: ""); textSize = 22f }
            addView(url)
            note(getString(R.string.manual_pin))
            val code = EditText(context).apply {
                inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD; textSize = 22f; setText(pin ?: "")
            }
            addView(code)
            button(getString(R.string.manual_save), main = true) {
                val typed = url.text.toString().trim().trimEnd('/')
                val u = if ("://" in typed || typed.isEmpty()) typed else "http://$typed"
                val p = code.text.toString().trim()
                val cloud = u.startsWith("https://")
                when {
                    Uri.parse(u).host.isNullOrEmpty() -> toast(R.string.manual_bad_url)
                    p.isNotEmpty() && !p.matches(PIN) || cloud && p.isEmpty() -> toast(R.string.manual_bad_pin)
                    cloud -> { savePin(p); connect(u, null) }
                    else -> { if (p.isNotEmpty()) savePin(p); showConnect(u) }
                }
            }
            button(getString(R.string.connect_again)) { showConnect() }
        }
    }

    /**
     * http без доказателство от сървъра се приема само вътре в мрежата: стар местен сървър без /api/discover.
     * Обхватът не е важен — стига адресът да е частен или в мрежата на самия таблет.
     */
    private fun isInternal(u: String): Boolean {
        val host = Uri.parse(u).host ?: return false
        if (u.startsWith("https://")) return true
        val p = host.split(".").mapNotNull { it.toIntOrNull() }
        val privateIp = p.size == 4 && (p[0] == 10 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31) || (p[0] == 100 && p[1] in 64..127))
        return privateIp || "." !in host || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".internal") ||
            Discovery.isNeighbour(host)
    }

    private fun connect(url: String, id: String?) {
        // Друг сървър = друг достъп: ПИН-ът и ролята се избират наново там.
        if (id != null && id != serverId && savedUrl != null) prefs.edit().remove("pin").apply()
        prefs.edit().putString("url", url).putString("serverId", id).apply()
        showWeb()
    }

    private fun savePin(p: String) = prefs.edit().putString("pin", p).apply()
    private fun toast(id: Int) = Toast.makeText(this, id, Toast.LENGTH_LONG).show()
    private fun openAndroidSettings() { try { startActivity(Intent(Settings.ACTION_SETTINGS)) } catch (_: Exception) {} }

    // --- Уеб екранът ---
    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(path: String = "/device") {
        searchNo++
        handler.removeCallbacksAndMessages(null)
        isOffline = false
        val root = FrameLayout(this)
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.textZoom = 100
            settings.userAgentString = "${settings.userAgentString} QROrders/${version()}"
            addJavascriptInterface(Bridge(), "QRBridge")
            webViewClient = object : WebViewClient() {
                override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                    if (req.isForMainFrame) setOffline(true)
                }
                override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                    handler.cancel(); setOffline(true)
                }
                /** Уеб двигателят е паднал (памет, обновяване на WebView): прави се нов, иначе пада цялото приложение. */
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    drop(view)
                    if (webShown) kiosk.postDelayed({ if (webShown && !isFinishing) showWeb() }, 1000)
                    return true
                }
                override fun onPageFinished(view: WebView, url: String) { if (!isOffline) { offline.visibility = View.GONE; failures = 0 } }
                override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                    // Само адресите на обекта; външни връзки не се отварят на устройството.
                    return req.url.host != Uri.parse(savedUrl ?: "").host
                }
            }
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        offline = TextView(this).apply {
            text = getString(R.string.offline_title) + "\n\n" + getString(R.string.offline_text)
            textSize = 34f; gravity = Gravity.CENTER; setTextColor(Color.WHITE); setBackgroundColor(Color.parseColor("#1E1714"))
            setPadding(dp(32), dp(32), dp(32), dp(32))
            visibility = View.GONE
        }
        root.addView(web)
        root.addView(offline)
        setContentView(root)
        webShown = true
        hideSystemUi()
        settle()
        web.loadUrl("${savedUrl ?: return}$path")
    }

    private fun drop(view: WebView) { (view.parent as? ViewGroup)?.removeView(view); view.destroy() }

    private fun setOffline(value: Boolean) {
        isOffline = value
        offline.visibility = if (value) View.VISIBLE else View.GONE
        if (!value) return
        handler.removeCallbacksAndMessages(null)
        failures++
        // Звукът е за персонала, но не цяла нощ, когато компютърът е изключен.
        if (failures <= 18) alarm()
        handler.postDelayed(::retry, if (failures == 1) 3_000 else 10_000)
    }

    /** Няма връзка: същият адрес или, ако сървърът е сменил адреса си, новият. */
    private fun retry() {
        if (!webShown) return
        if (serverId == null) { isOffline = false; web.loadUrl("${savedUrl ?: return}/device"); return }
        if (relocating) { handler.postDelayed(::retry, 3_000); return } // вече се търси
        relocate { ok -> if (ok) { isOffline = false; web.loadUrl("${savedUrl}/device") } else setOffline(true) }
    }

    /** Търси нашия сървър (по ключа му) и при нов адрес пренася достъпа на таблета, без нов ПИН. */
    private fun relocate(done: (Boolean) -> Unit) {
        val id = serverId ?: return
        val old = savedUrl ?: return
        if (relocating) return
        relocating = true
        val deep = failures % 6 == 2
        thread {
            val found = Discovery.ask(old, id) ?: Discovery.find(deep).firstOrNull { it.id == id }
            runOnUiThread {
                relocating = false
                if (found != null && found.url != old) moveTo(old, found.url)
                if (webShown) done(found != null)
            }
        }
    }

    /** Достъпът на таблета е бисквитка за стария адрес. Новият адрес е доказан с ключа на същия сървър. */
    private fun moveTo(old: String, new: String) {
        val jar = CookieManager.getInstance()
        val token = jar.getCookie(old)?.split(";")?.map { it.trim() }?.firstOrNull { it.startsWith("dt=") }
        if (token != null) jar.setCookie(new, "$token; Path=/; Max-Age=157680000; HttpOnly; SameSite=Lax")
        jar.flush()
        prefs.edit().putString("url", new).apply()
    }

    /** Звуков сигнал за персонала, докато няма връзка. */
    private fun alarm() {
        try { ToneGenerator(AudioManager.STREAM_ALARM, 80).startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 600) } catch (_: Exception) {}
    }

    // --- Цял екран и заключване ---
    private fun hideSystemUi() {
        if (!webShown) return
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or
            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
    }

    /** Пълно заключване до рестарта (screen pinning). Пуска се от служебното меню, защото Android иска потвърждение. */
    private fun startKiosk() {
        try {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            if (am.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_NONE) startLockTask()
        } catch (_: Exception) {}
    }
    private fun stopKiosk() { try { stopLockTask() } catch (_: Exception) {} }

    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus) hideSystemUi() }

    /** Служебно меню: 5 бързи докосвания в горния ляв ъгъл → ПИН. */
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (webShown && ev.action == MotionEvent.ACTION_DOWN && ev.x < dp(80) && ev.y < dp(80)) knock()
        return super.dispatchTouchEvent(ev)
    }

    private fun knock() {
        val now = System.currentTimeMillis()
        cornerTaps = if (now - lastTap < 600) cornerTaps + 1 else 1
        lastTap = now
        if (cornerTaps >= 5) { cornerTaps = 0; askPin(::showMenu) }
    }

    private fun askPin(then: () -> Unit) {
        if (pin == null) { then(); return }
        val input = EditText(this).apply { inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD; textSize = 24f }
        AlertDialog.Builder(this).setTitle(R.string.pin_title).setView(input)
            .setPositiveButton(R.string.ok) { _, _ -> if (input.text.toString() == pin) then() else toast(R.string.pin_wrong) }
            .setNegativeButton(R.string.cancel, null).show()
    }

    private fun showMenu() = screen {
        title(getString(R.string.menu_title))
        note(getString(R.string.menu_about, version(), savedUrl ?: "—"))
        button(getString(R.string.menu_back), main = true) { showWeb() }
        button(getString(R.string.menu_role)) { showWeb("/device?change=1") }
        button(getString(R.string.menu_pin)) { showWeb(); kiosk.postDelayed(::startKiosk, 1000) }
        button(getString(R.string.menu_server)) { showConnect() }
        if (!autoStartGranted()) button(getString(R.string.menu_autostart)) { requestAutoStart() }
        button(getString(R.string.menu_update)) {
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$savedUrl/app"))) } catch (_: Exception) { toast(R.string.menu_no_browser) }
        }
        button(getString(R.string.menu_android)) { openAndroidSettings() }
        button(getString(R.string.menu_exit)) { stopKiosk(); setHomeEnabled(false); prefs.edit().remove("autostartAsked").apply(); finishAffinity() }
    }

    private fun version(): String = packageManager.getPackageInfo(packageName, 0).versionName ?: ""

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Без изход от приложението. TV кутия няма допир: там менюто е с 5 бързи „Назад“ на дистанционното.
        if (webShown) { knock(); if (web.canGoBack()) web.goBack() }
        else if (savedUrl != null) showWeb()
    }

    /** Достъпно от уеб страницата като window.QRBridge. */
    inner class Bridge {
        @JavascriptInterface
        fun printEscPos(host: String, port: Int, base64: String): Boolean = Printer.print(host, port, base64)

        @JavascriptInterface
        fun version(): String = this@MainActivity.version()

        /** ПИН-ът на обекта важи и за служебното меню. Идва при избор на роля и при смяна в „Помощник“. */
        @JavascriptInterface
        fun setExitPin(value: String) {
            if (!value.matches(PIN)) return
            runOnUiThread { if (webShown && value != pin) { savePin(value); settle() } }
        }

        /** Екранът е отворен, но сървърът не отговаря: може да е с нов адрес. */
        @JavascriptInterface
        fun serverLost() {
            runOnUiThread {
                val before = savedUrl
                failures++
                if (webShown && !isOffline) relocate { ok -> if (ok && savedUrl != before) { failures = 0; web.loadUrl("$savedUrl/device") } }
            }
        }
    }

    private companion object {
        var live: WeakReference<MainActivity>? = null
        const val REQ_AUTOSTART = 1
        val PIN = Regex("\\d{4,8}")
        val INK = Color.parseColor("#12161C")
        val QUIET = Color.parseColor("#566070")
        val SOFT = Color.parseColor("#E9ECEF")
    }
}
