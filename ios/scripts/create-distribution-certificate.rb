#!/usr/bin/env ruby
# Creates the Apple Distribution certificate iOS CI signs with and stores it in this repository's
# GitHub secrets IOS_DISTRIBUTION_P12 (base64 of a .p12) and IOS_DISTRIBUTION_PASSWORD. Run once,
# and again within 30 days of its expiry (a year after creation; the lane warns). Needs gh signed
# in with access to the repository's secrets and the App Store Connect API key:
#   ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_….p8 \
#     bundle exec ruby ios/scripts/create-distribution-certificate.rb [--revoke <certificate id>]
# --revoke removes a previous certificate (its id is printed when it is created) once the new one
# is stored. The private key and password are never printed or written to disk, so local builds
# use a distribution certificate of your own in the login keychain.
require "base64"
require "openssl"
require "securerandom"
require "spaceship"

revoke = ARGV.include?("--revoke") ? ARGV[ARGV.index("--revoke") + 1] : nil

Spaceship::ConnectAPI.token = Spaceship::ConnectAPI::Token.create(
  key_id: ENV.fetch("ASC_KEY_ID"),
  issuer_id: ENV.fetch("ASC_ISSUER_ID"),
  filepath: File.expand_path(ENV.fetch("ASC_KEY_PATH"))
)

key = OpenSSL::PKey::RSA.new(2048)
csr = OpenSSL::X509::Request.new
csr.version = 0
csr.subject = OpenSSL::X509::Name.new([["CN", "SwipeSort CI"], ["C", "US"]])
csr.public_key = key
csr.sign(key, OpenSSL::Digest::SHA256.new)

cert = Spaceship::ConnectAPI::Certificate.create(certificate_type: "DISTRIBUTION", csr_content: csr.to_pem)
x509 = OpenSSL::X509::Certificate.new(Base64.decode64(cert.certificate_content))

# SHA-1/3DES encryption, which every version of macOS's `security import` reads.
password = SecureRandom.hex(24)
p12 = OpenSSL::PKCS12.create(password, "SwipeSort CI", key, x509, nil, "PBE-SHA1-3DES", "PBE-SHA1-3DES", 2048, 2048).to_der

def set_secret(name, value)
  IO.popen(["gh", "secret", "set", name], "w") { |io| io.write(value) }
  abort("gh secret set #{name} failed") unless $?.success?
end
set_secret("IOS_DISTRIBUTION_P12", Base64.strict_encode64(p12))
set_secret("IOS_DISTRIBUTION_PASSWORD", password)

puts "Created Apple Distribution certificate #{cert.id} (serial #{cert.serial_number}), expires #{cert.expiration_date}"
puts "Stored IOS_DISTRIBUTION_P12 and IOS_DISTRIBUTION_PASSWORD"

if revoke
  Spaceship::ConnectAPI::Certificate.get(certificate_id: revoke).delete!
  puts "Revoked certificate #{revoke}"
end
