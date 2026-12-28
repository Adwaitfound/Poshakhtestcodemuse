require 'csv'
require 'json'
require 'digest'
require 'open3'
require 'time'
require 'tempfile'

def phone(value)
  digits = value.to_s.gsub(/\D/, '')
  digits = digits[1..-1] if digits.length == 11 && digits.start_with?('0')
  digits = "91#{digits}" if digits.length == 10
  digits.match?(/\A91\d{10}\z/) ? "+#{digits}" : nil
end

def email(value)
  text = value.to_s.strip.downcase
  text.match?(/\A[^@\s]+@[^@\s]+\.[a-z]{2,}\z/) ? text : nil
end

def name_key(value)
  value.to_s.downcase.gsub(/[^a-z0-9]/, '')
end

def compatible_names(first, second)
  first = name_key(first)
  second = name_key(second)
  first.empty? || second.empty? || first == second ||
    ([first.length, second.length].min >= 4 && (first.start_with?(second) || second.start_with?(first)))
end

def query(statement)
  output, errors, result = Tempfile.create(['fc-customer-import', '.sql']) do |file|
    file.write(statement)
    file.flush
    Open3.capture3('npx', '--yes', 'supabase', 'db', 'query', '--linked', '--file', file.path)
  end
  abort("Database query failed: #{errors.lines.first.to_s.strip}") unless result.success?
  JSON.parse(output).fetch('rows')
end

def quoted(value)
  "'#{value.to_s.gsub("'", "''")}'"
end

if ARGV.delete('--self-test')
  raise 'Phone normalization failed' unless phone('09823 086710') == '+919823086710'
  raise 'Country normalization failed' unless phone('+91 9823086710') == '+919823086710'
  raise 'Invalid phone accepted' unless phone('91917798887408').nil?
  raise 'Email normalization failed' unless email(' HELLO@EXAMPLE.COM ') == 'hello@example.com'
  raise 'Invalid email accepted' unless email('hello@example.com.').nil?
  raise 'Different people merged' if compatible_names('Adwait Parchure', 'Avani Awasthee')
  raise 'Missing names not matched' unless compatible_names('', 'Vaidehi Thorat')
  parsed = CSV.parse("email,email,phone,fn\nfirst@example.com,second@example.com,9823086710,\"Name\nTwo\"\n")
  raise 'Duplicate columns lost' unless parsed[1][0..1].length == 2
  raise 'Multiline parsing failed' unless parsed[1][3] == "Name\nTwo"
  puts 'Customer import self-tests passed'
  exit
end

apply = ARGV.delete('--apply')
abort('Usage: ruby scripts/import-fc-customers.rb [--apply] FILE.csv ...') if ARGV.empty?
snapshot = query("select md5(coalesce(string_agg(id || coalesce(data::text,''),'|' order by id),'')) as checksum, coalesce(jsonb_agg(jsonb_build_object('id',id,'data',data,'name',name,'email',email,'phone',phone)),'[]') as customers from offline_customers;").first
existing = snapshot.fetch('customers')
contacts = existing.map do |row|
  data = row['data'] || {}
  data = data.dup
  %w[name email phone].each { |field| data[field] = row[field] if data[field].to_s.strip.empty? && !row[field].to_s.strip.empty? }
  { 'id' => row['id'], 'data' => data, 'original' => row['data'] || {}, 'existing' => true }
end
stats = { rows: 0, skipped_empty: 0, merged: 0, shared_phone_separate: 0, invalid_phones: 0, invalid_emails: 0 }
now = Time.now.utc.iso8601

ARGV.each do |path|
  rows = CSV.read(path, encoding: 'bom|utf-8')
  headers = rows.shift
  shopify = headers.include?('Customer ID')
  required = shopify ? ['First Name', 'Last Name', 'Email', 'Phone'] : ['fn', 'ln', 'email', 'phone']
  abort("Unsupported CSV headers: #{File.basename(path)}") unless (required - headers).empty?
  rows.each_with_index do |row, index|
    stats[:rows] += 1
    fields = Hash.new { |hash, key| hash[key] = [] }
    headers.each_with_index { |header, column| fields[header] << row[column].to_s.strip }
    names = [fields[shopify ? 'First Name' : 'fn'].first, fields[shopify ? 'Last Name' : 'ln'].first]
    name = names.reject { |part| part.to_s.empty? || %w[. - none null].include?(part.downcase) }.join(' ').gsub(/\s+/, ' ').strip
    name = '' if name.match?(/\A[.\s]*<name>[.\s]*\z/i)
    raw_emails = fields[shopify ? 'Email' : 'email'].reject(&:empty?)
    raw_phones = fields[shopify ? 'Phone' : 'phone'] + (shopify ? fields['Default Address Phone'] : [])
    raw_phones = raw_phones.reject(&:empty?)
    emails = raw_emails.map { |value| email(value) }.compact.uniq
    phones = raw_phones.map { |value| phone(value) }.compact.uniq
    stats[:invalid_emails] += raw_emails.count { |value| email(value).nil? }
    stats[:invalid_phones] += raw_phones.count { |value| phone(value).nil? }
    if name.empty? && emails.empty? && phones.empty?
      stats[:skipped_empty] += 1
      next
    end
    identity = Digest::SHA256.hexdigest("#{File.basename(path)}:#{index}:#{row.to_json}")[0, 32]
    id = "fc-import-#{identity}"
    matches = contacts.select do |contact|
      data = contact['data']
      stored_emails = [data['email'], *Array(data['alternateEmails'])].map { |value| email(value) }.compact
      stored_phones = [data['phone'], *Array(data['alternatePhones'])].map { |value| phone(value) }.compact
      contact['id'] == id || !(stored_emails & emails).empty? ||
        (!(stored_phones & phones).empty? && compatible_names(data['importContactName'] || data['name'], name))
    end
    contact = contacts.find { |entry| entry['id'] == id } || (matches.length == 1 ? matches.first : nil)
    unless contact
      stats[:shared_phone_separate] += 1 if contacts.any? { |entry| phones.include?(phone(entry['data']['phone'])) }
      contact = { 'id' => id, 'data' => { 'name' => name.empty? ? (emails.first || phones.first) : name, 'importContactName' => name, 'createdAt' => now, 'createdFromStore' => 'fc', 'storeTags' => ['fc'] }, 'existing' => false }
      contacts << contact
    else
      stats[:merged] += 1
    end
    data = contact['data']
    if !name.empty? && (data['name'].to_s.strip.empty? || data['importContactName'] == '')
      data['name'] = name
      data['importContactName'] = name
    end
    data['email'] = emails.first if data['email'].to_s.strip.empty? && !emails.empty?
    data['phone'] = phones.first if data['phone'].to_s.strip.empty? && !phones.empty?
    location_fields = shopify ? {
      'address' => [fields['Default Address Address1'].first, fields['Default Address Address2'].first].reject { |value| value.to_s.empty? }.join(', '),
      'city' => fields['Default Address City'].first,
      'state' => fields['Default Address Province Code'].first,
      'postcode' => fields['Default Address Zip'].first,
      'country' => fields['Default Address Country Code'].first
    } : { 'city' => fields['ct'].first, 'state' => fields['st'].first, 'postcode' => fields['zip'].first, 'country' => fields['country'].first }
    location_fields.each do |field, value|
      data[field] = value if data[field].to_s.strip.empty? && !value.to_s.strip.empty?
    end
    alternate_emails = (Array(data['alternateEmails']) + emails).uniq.reject { |value| email(value) == email(data['email']) }
    alternate_phones = (Array(data['alternatePhones']) + phones).uniq.reject { |value| phone(value) == phone(data['phone']) }
    data['alternateEmails'] = alternate_emails unless alternate_emails.empty?
    data['alternatePhones'] = alternate_phones unless alternate_phones.empty?
    data['storeTags'] = (Array(data['storeTags']) + ['fc']).uniq
    data['importSources'] = (Array(data['importSources']) + [File.basename(path)]).uniq
  end
end

inserts = contacts.reject { |contact| contact['existing'] }
updates = contacts.select { |contact| contact['existing'] && contact['data'] != contact['original'] }
puts JSON.pretty_generate(stats.merge(existing: existing.length, new_customers: inserts.length, enriched_existing: updates.length, expected_total: existing.length + inserts.length))
exit unless apply

payload = (inserts + updates).map { |contact| { id: contact['id'], data: contact['data'], existing: !!contact['existing'] } }
statement = <<~SQL
  begin;
  set local lock_timeout='5s';
  set local statement_timeout='30s';
  lock table offline_customers in share row exclusive mode;
  do $$ begin
    if (select md5(coalesce(string_agg(id || coalesce(data::text,''),'|' order by id),'')) from offline_customers) <> #{quoted(snapshot.fetch('checksum'))} then
      raise exception 'Customers changed since preview; retry the import';
    end if;
  end $$;
  create temporary table import_contacts as select * from jsonb_to_recordset(#{quoted(payload.to_json)}::jsonb) as entry(id text,data jsonb,existing boolean);
  insert into offline_customers(id,name,email,phone,data,created_at)
    select id,data->>'name',data->>'email',data->>'phone',data,(data->>'createdAt')::timestamptz from import_contacts where not existing;
  update offline_customers customer set data=entry.data
    from import_contacts entry where entry.existing and customer.id=entry.id;
  select count(*) as imported_records from import_contacts;
  commit;
SQL
query(statement)
verification = query("select count(*) as total,count(*) filter (where data->'storeTags' ? 'fc') as fc_tagged from offline_customers;").first
raise 'Import count verification failed' unless verification.fetch('total') == existing.length + inserts.length
puts JSON.pretty_generate(verification.merge('status' => 'Customer import verified'))