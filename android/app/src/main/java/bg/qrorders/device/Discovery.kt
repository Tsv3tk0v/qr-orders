package bg.qrorders.device

import android.util.Base64
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Намерен и проверен сървър. `id` е отпечатък на ключа му и не се сменя с адреса. */
data class Server(val id: String, val name: String, val url: String, val needsSetup: Boolean)

/**
 * Намира местния сървър без въвеждане на адрес (реш. 25), какъвто и да е обхватът на мрежата:
 * въпрос до всички (UDP) → име „qr-orders“ в DNS → обхождане на адресите около таблета.
 * Всеки отговор е подписан върху случайно число от таблета: чуждо устройство не може да се представи за сървъра.
 */
object Discovery {
    private const val UDP_PORT = 47820
    private val PORTS = intArrayOf(80, 8080, 8088, 8880)
    private const val HOSTNAME = "qr-orders"

    /** Пълно търсене. `deep` включва и обхождането на адресите (няколко секунди). */
    fun find(deep: Boolean = true): List<Server> {
        val direct = broadcast().ifEmpty { byName() }
        return (if (direct.isEmpty() && deep) scan() else direct).distinctBy { it.id }
    }

    /** Пита конкретен адрес. null = там няма наш сървър (или не е този с `expectId`). */
    fun ask(url: String, expectId: String? = null, timeoutMs: Int = 2500): Server? = try {
        val nonce = nonce()
        val c = URL("${url.trimEnd('/')}/api/discover?nonce=$nonce").openConnection() as HttpURLConnection
        c.connectTimeout = timeoutMs; c.readTimeout = timeoutMs
        c.instanceFollowRedirects = false
        try {
            // Чуждо устройство може да върне каквото и да е: четем най-много 4 KB.
            val body = ByteArray(4096); var n = 0
            c.inputStream.use { while (n < body.size) { val k = it.read(body, n, body.size - n); if (k < 0) break; n += k } }
            read(String(body, 0, n, Charsets.UTF_8), nonce)?.let { (j, id) -> server(j, id, url.trimEnd('/')) }
                ?.takeIf { expectId == null || it.id == expectId }
        } finally { c.disconnect() }
    } catch (_: Exception) { null }

    // --- 1. Въпрос до всички в мрежата ---
    private fun broadcast(): List<Server> {
        val found = ArrayList<Server>()
        try {
            DatagramSocket().use { s ->
                s.broadcast = true
                val nonce = nonce()
                val q = JSONObject().put("q", "qr-orders").put("nonce", nonce).toString().toByteArray()
                val targets = (networks().mapNotNull { it.broadcast } + InetAddress.getByName("255.255.255.255")).distinct()
                val end = System.currentTimeMillis() + 1800
                var nextSend = 0L
                val buf = ByteArray(4096)
                while (System.currentTimeMillis() < end) {
                    if (System.currentTimeMillis() >= nextSend) {
                        targets.forEach { t -> try { s.send(DatagramPacket(q, q.size, t, UDP_PORT)) } catch (_: Exception) {} }
                        nextSend = System.currentTimeMillis() + 500
                    }
                    s.soTimeout = 150
                    val p = DatagramPacket(buf, buf.size)
                    try { s.receive(p) } catch (_: SocketTimeoutException) { if (found.isNotEmpty()) break else continue }
                    val (j, id) = read(String(p.data, 0, p.length, Charsets.UTF_8), nonce) ?: continue
                    val port = j.optInt("port", 80)
                    found += server(j, id, urlOf(p.address.hostAddress ?: continue, port))
                }
            }
        } catch (_: Exception) { /* няма мрежа */ }
        return found
    }

    // --- 2. Име във вътрешния DNS (за разделени мрежи: администраторът добавя запис qr-orders) ---
    private fun byName(): List<Server> {
        try { InetAddress.getByName(HOSTNAME) } catch (_: Exception) { return emptyList() }
        return PORTS.toList().mapNotNull { ask(urlOf(HOSTNAME, it), null, 1200) }.take(1)
    }

    // --- 3. Обхождане на адресите около таблета ---
    private fun scan(): List<Server> {
        val hosts = networks().flatMap { hostsAround(it.address, it.prefix) }.distinct()
        if (hosts.isEmpty()) return emptyList()
        val open = ConcurrentLinkedQueue<String>()
        val pool = Executors.newFixedThreadPool(96)
        for (port in PORTS) for (h in hosts) pool.execute {
            try { Socket().use { it.connect(InetSocketAddress(h, port), 500) }; open += urlOf(h, port) } catch (_: Exception) {}
        }
        pool.shutdown()
        pool.awaitTermination(40, TimeUnit.SECONDS)
        val ask = Executors.newFixedThreadPool(16)
        val found = ConcurrentLinkedQueue<Server>()
        open.forEach { u -> ask.execute { ask(u)?.let { found += it } } }
        ask.shutdown()
        ask.awaitTermination(15, TimeUnit.SECONDS)
        return found.toList()
    }

    private class Net(val address: Int, val prefix: Int, val broadcast: InetAddress?)

    private fun networks(): List<Net> = try {
        NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }.flatMap { n ->
            n.interfaceAddresses.filter { it.address is Inet4Address && !it.address.isLoopbackAddress }
                .map { Net(toInt(it.address), it.networkPrefixLength.toInt(), it.broadcast) }
        }
    } catch (_: Exception) { emptyList() }

    /** Адресите на таблета — показват се при неуспех, за да се види в коя мрежа е. */
    fun ownAddresses(): List<String> = networks().map { toText(it.address) }

    /** Дали адресът е в същата мрежа като таблета (тогава http е наред и при нестандартен обхват). */
    fun isNeighbour(host: String): Boolean {
        val ip = try { InetAddress.getByName(host) } catch (_: Exception) { return false }
        if (ip !is Inet4Address) return false
        return networks().any { val m = mask(it.prefix); (toInt(ip) and m) == (it.address and m) }
    }

    /** Мрежи до 1022 адреса се обхождат цели; при по-големи — само четирите /24 около таблета. */
    internal fun hostsAround(address: Int, prefix: Int): List<String> {
        val p = prefix.coerceIn(22, 30)
        val base = address and mask(p)
        return (1 until (1 shl (32 - p)) - 1).map { base + it }.filter { it != address }.map(::toText)
    }

    private fun mask(prefix: Int) = if (prefix <= 0) 0 else -1 shl (32 - prefix.coerceAtMost(32))
    private fun toInt(a: InetAddress) = a.address.fold(0) { r, b -> (r shl 8) or (b.toInt() and 255) }
    private fun toText(v: Int) = "${v ushr 24 and 255}.${v ushr 16 and 255}.${v ushr 8 and 255}.${v and 255}"
    private fun urlOf(host: String, port: Int) = if (port == 80) "http://$host" else "http://$host:$port"
    private fun nonce() = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    private fun server(j: JSONObject, id: String, url: String) =
        Server(id, j.optString("name").ifBlank { "QR поръчки" }.take(60), url, j.optBoolean("needsSetup"))

    /** Приема отговора само ако подписът е върху нашето число и ключът отговаря на идентификатора. */
    private fun read(text: String, nonce: String): Pair<JSONObject, String>? = try {
        val j = JSONObject(text)
        val id = j.getString("id")
        val key = Base64.decode(j.getString("publicKey"), Base64.DEFAULT)
        val sha = MessageDigest.getInstance("SHA-256").digest(key).joinToString("") { "%02x".format(it) }
        val ok = j.optString("app") == "qr-orders" && j.optString("nonce") == nonce && sha.take(32) == id &&
            Signature.getInstance("SHA256withECDSA").run {
                initVerify(KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(key)))
                update("qr-orders|$id|$nonce".toByteArray())
                verify(Base64.decode(j.getString("proof"), Base64.DEFAULT))
            }
        if (ok) j to id else null
    } catch (_: Exception) { null }
}
